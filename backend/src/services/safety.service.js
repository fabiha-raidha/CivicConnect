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
    const [zonesResult, hydrantsResult] = await Promise.all([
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
          last_inspected_at
        FROM emergency_resources
        WHERE is_verified IS TRUE
          AND verification_status = 'VERIFIED'
          AND LOWER(category) IN (
            'fire_hydrant',
            'water_hydrant',
            'hydrant'
          )
        ORDER BY name ASC, id ASC;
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
        longitude: Number(resource.longitude)
      }))
      .filter(resource =>
        hasValidCoordinates(resource.latitude, resource.longitude)
      );

    return { hazard_zones: hazardZones, hydrants };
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
        last_inspected_at
      FROM emergency_resources
      WHERE is_verified IS TRUE
        AND verification_status = 'VERIFIED'
      ORDER BY category ASC, name ASC, id ASC;
    `);

    return result.rows
      .map(resource => ({
        ...resource,
        latitude: Number(resource.latitude),
        longitude: Number(resource.longitude)
      }))
      .filter(resource =>
        hasValidCoordinates(resource.latitude, resource.longitude)
      );
  }
}

module.exports = SafetyService;
