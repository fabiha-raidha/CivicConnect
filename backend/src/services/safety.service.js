const crypto = require('crypto');
const db = require('../config/db');
const AuditService = require('./auditService');

function safetyError(message, statusCode, code) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  return error;
}

function hasValidCoordinates(latitude, longitude) {
  const hasValue = value =>
    value !== null &&
    value !== undefined &&
    !(typeof value === 'string' && value.trim() === '');

  return hasValue(latitude) &&
    hasValue(longitude) &&
    Number.isFinite(Number(latitude)) &&
    Number.isFinite(Number(longitude)) &&
    Number(latitude) >= -90 &&
    Number(latitude) <= 90 &&
    Number(longitude) >= -180 &&
    Number(longitude) <= 180;
}

function formatDateOnly(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? null
    : parsed.toISOString().slice(0, 10);
}

class SafetyService {
  static async createIncident({ userId, incidentData, req }) {
    const datePart = new Date()
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, '');
    const trackingCode =
      `FI-${datePart}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    return db.transaction(async client => {
      const result = await client.query(`
        INSERT INTO incidents (
          tracking_code,
          reporter_user_id,
          incident_type,
          severity,
          title,
          description,
          latitude,
          longitude,
          location_description,
          block,
          occurrence_time,
          status
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'Reported')
        RETURNING
          id,
          tracking_code,
          incident_type,
          severity,
          title,
          description,
          latitude,
          longitude,
          location_description,
          block,
          occurrence_time,
          status,
          created_at;
      `, [
        trackingCode,
        userId,
        incidentData.incident_type,
        incidentData.severity,
        incidentData.title,
        incidentData.description,
        incidentData.latitude,
        incidentData.longitude,
        incidentData.location_description,
        incidentData.block,
        incidentData.occurrence_time
      ]);

      const incident = result.rows[0];
      await AuditService.logAction({
        userId,
        action: 'FIRE_SAFETY_INCIDENT_REPORTED',
        entityType: 'INCIDENTS',
        entityId: incident.id,
        details: {
          trackingCode: incident.tracking_code,
          incidentType: incident.incident_type,
          severity: incident.severity,
          block: incident.block
        },
        req,
        required: true,
        client
      });

      return incident;
    });
  }

  static async getMyIncidents(userId) {
    const result = await db.query(`
      SELECT
        id,
        tracking_code,
        incident_type,
        severity,
        title,
        description,
        latitude,
        longitude,
        location_description,
        block,
        occurrence_time,
        status,
        created_at,
        updated_at
      FROM incidents
      WHERE reporter_user_id = $1
      ORDER BY created_at DESC, id DESC;
    `, [userId]);

    return result.rows;
  }

  static async getSafetyMap() {
    const [zonesResult, hydrantsResult, incidentsResult] = await Promise.all([
      db.query(`
        SELECT
          id,
          title,
          hazard_type,
          severity,
          description,
          radius_meters,
          center_latitude,
          center_longitude,
          polygon_geojson,
          block,
          expires_at,
          created_at
        FROM hazard_zones
        WHERE is_active IS TRUE
          AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
        ORDER BY created_at DESC, id DESC;
      `),
      db.query(`
        SELECT
          id,
          name,
          address,
          block,
          contact_phone,
          latitude,
          longitude,
          operational_hours,
          last_inspected_at,
          next_service_due
        FROM emergency_resources
        WHERE is_verified IS TRUE
          AND verification_status = 'VERIFIED'
          AND LOWER(category) IN (
            'fire_hydrant',
            'water_hydrant',
            'hydrant'
          )
        ORDER BY name ASC, id ASC;
      `),
      db.query(`
        SELECT
          id,
          tracking_code,
          incident_type,
          severity,
          title,
          description,
          latitude,
          longitude,
          location_description,
          block,
          occurrence_time,
          status,
          created_at
        FROM incidents
        WHERE COALESCE(status, 'Reported') NOT IN ('False Alarm', 'Resolved', 'Closed')
        ORDER BY created_at DESC, id DESC;
      `)
    ]);

    const hazardZones = zonesResult.rows
      .map(zone => ({
        ...zone,
        center_latitude: Number(zone.center_latitude),
        center_longitude: Number(zone.center_longitude)
      }))
      .filter(zone =>
        hasValidCoordinates(zone.center_latitude, zone.center_longitude)
      );

    const hydrants = hydrantsResult.rows
      .map(resource => ({
        ...resource,
        latitude: Number(resource.latitude),
        longitude: Number(resource.longitude),
        last_serviced_at: formatDateOnly(resource.last_inspected_at),
        next_service_due: formatDateOnly(resource.next_service_due)
      }))
      .filter(resource =>
        hasValidCoordinates(resource.latitude, resource.longitude)
      );

    const incidents = incidentsResult.rows
      .map(inc => ({
        ...inc,
        latitude: Number(inc.latitude),
        longitude: Number(inc.longitude)
      }))
      .filter(inc =>
        hasValidCoordinates(inc.latitude, inc.longitude)
      );

    return { hazard_zones: hazardZones, hydrants, incidents };
  }

  static async broadcastSos({
    title,
    hazardType,
    block,
    description,
    latitude,
    longitude,
    radiusMeters,
    userId,
    req
  }) {
    return db.transaction(async client => {
      const zoneResult = await client.query(`
        INSERT INTO hazard_zones (
          title,
          hazard_type,
          severity,
          description,
          radius_meters,
          center_latitude,
          center_longitude,
          block,
          is_active,
          authorized_by_user_id
        )
        VALUES ($1, $2, 'CRITICAL', $3, $4, $5, $6, $7, TRUE, $8)
        RETURNING
          id,
          title,
          hazard_type,
          severity,
          description,
          radius_meters,
          center_latitude,
          center_longitude,
          block,
          is_active,
          authorized_by_user_id,
          expires_at,
          created_at;
      `, [
        title,
        hazardType,
        description,
        radiusMeters,
        latitude,
        longitude,
        block,
        userId
      ]);
      const zone = zoneResult.rows[0];

      const notificationResult = await client.query(`
        INSERT INTO notifications (user_id, title, message, type)
        SELECT DISTINCT
          u.id,
          $1,
          $2,
          'EMERGENCY_SOS'
        FROM users u
        JOIN user_roles ur ON ur.user_id = u.id
        JOIN roles recipient_role ON recipient_role.id = ur.role_id
        WHERE recipient_role.name = 'CITIZEN'
          AND COALESCE(u.is_active, TRUE) = TRUE
          AND (
            $3 = 'All Blocks'
            OR LOWER(TRIM(REGEXP_REPLACE(
              COALESCE(u.residential_block, ''),
              '^Block[[:space:]]+',
              '',
              'i'
            ))) = LOWER(TRIM(REGEXP_REPLACE(
              $3,
              '^Block[[:space:]]+',
              '',
              'i'
            )))
          );
      `, [
        title,
        description,
        block
      ]);

      await AuditService.logAction({
        userId,
        action: 'EMERGENCY_SOS_BROADCAST',
        entityType: 'HAZARD_ZONES',
        entityId: zone.id,
        details: {
          title,
          hazardType,
          block,
          notifiedCount: notificationResult.rowCount
        },
        req,
        required: true,
        client
      });

      return { zone, notifiedCount: notificationResult.rowCount };
    });
  }

  static async getActiveSosAlerts() {
    const result = await db.query(`
      SELECT
        id,
        title,
        hazard_type,
        severity,
        description,
        radius_meters,
        center_latitude,
        center_longitude,
        block,
        expires_at,
        created_at
      FROM hazard_zones
      WHERE is_active IS TRUE
        AND severity = 'CRITICAL'
        AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
      ORDER BY created_at DESC, id DESC
      LIMIT 5;
    `);

    return result.rows;
  }

  static async getHydrants() {
    const map = await this.getSafetyMap();
    return map.hydrants;
  }

  static async updateHydrantServiceDates({
    hydrantId,
    lastServicedAt,
    nextServiceDue,
    userId,
    req
  }) {
    return db.transaction(async client => {
      const result = await client.query(`
        UPDATE emergency_resources
        SET
          last_inspected_at = $1::date,
          next_service_due = $2::date,
          verified_by_user_id = $3,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = $4
          AND LOWER(category) IN (
            'fire_hydrant',
            'water_hydrant',
            'hydrant'
          )
        RETURNING
          id,
          name,
          address,
          block,
          latitude,
          longitude,
          last_inspected_at,
          next_service_due;
      `, [lastServicedAt, nextServiceDue, userId, hydrantId]);

      if (result.rowCount === 0) {
        throw safetyError('Fire hydrant not found.', 404, 'HYDRANT_NOT_FOUND');
      }

      const updated = result.rows[0];
      await AuditService.logAction({
        userId,
        action: 'HYDRANT_SERVICE_DATES_UPDATED',
        entityType: 'EMERGENCY_RESOURCES',
        entityId: updated.id,
        details: { lastServicedAt, nextServiceDue },
        req,
        required: true,
        client
      });

      return {
        ...updated,
        latitude: Number(updated.latitude),
        longitude: Number(updated.longitude),
        last_serviced_at: formatDateOnly(updated.last_inspected_at),
        next_service_due: formatDateOnly(updated.next_service_due)
      };
    });
  }

  static async getVerifiedEmergencyResources() {
    const result = await db.query(`
      SELECT
        id,
        name,
        category,
        address,
        block,
        contact_phone,
        secondary_phone,
        latitude,
        longitude,
        operational_hours,
        verification_status,
        last_inspected_at,
        next_service_due
      FROM emergency_resources
      WHERE is_verified IS TRUE
        AND verification_status = 'VERIFIED'
      ORDER BY category ASC, name ASC, id ASC;
    `);

    return result.rows
      .map(resource => ({
        ...resource,
        latitude: Number(resource.latitude),
        longitude: Number(resource.longitude),
        last_serviced_at: formatDateOnly(resource.last_inspected_at),
        next_service_due: formatDateOnly(resource.next_service_due)
      }))
      .filter(resource =>
        hasValidCoordinates(resource.latitude, resource.longitude)
      );
  }
}

module.exports = SafetyService;