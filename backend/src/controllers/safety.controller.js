const SafetyService = require('../services/safety.service');

const VALID_BLOCKS = new Set(
  Array.from({ length: 13 }, (_, index) =>
    `Block ${String.fromCharCode(65 + index)}`
  )
);
VALID_BLOCKS.add('All Blocks');
const INCIDENT_TYPES = new Set([
  'FIRE_OUTBREAK',
  'GAS_LEAK',
  'ELECTRICAL_HAZARD',
  'BLOCKED_FIRE_ACCESS'
]);
const SEVERITIES = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validationError(res, code, message) {
  return res.status(400).json({
    success: false,
    error: { code, message }
  });
}

class SafetyController {
  static async getActiveSos(req, res, next) {
    try {
      const alerts = await SafetyService.getActiveSosAlerts();
      return res.status(200).json({
        success: true,
        data: { alerts, count: alerts.length }
      });
    } catch (error) {
      next(error);
    }
  }

  static async broadcastSos(req, res, next) {
    const body = req.body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const hazardType =
      typeof body.hazard_type === 'string' ? body.hazard_type.trim() : '';
    const description =
      typeof body.description === 'string' ? body.description.trim() : '';
    const block = body.block;
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    const radiusMeters = Number(body.radius_meters);

    if (!title || title.length > 200) {
      return validationError(
        res,
        'INVALID_SOS_TITLE',
        'An SOS title is required and must not exceed 200 characters.'
      );
    }
    if (!hazardType || hazardType.length > 50) {
      return validationError(
        res,
        'INVALID_SOS_HAZARD_TYPE',
        'Provide a hazard type no longer than 50 characters.'
      );
    }
    if (!description || description.length > 5000) {
      return validationError(
        res,
        'INVALID_SOS_DESCRIPTION',
        'An SOS description is required and must not exceed 5,000 characters.'
      );
    }
    if (!VALID_BLOCKS.has(block)) {
      return validationError(
        res,
        'INVALID_SOS_BLOCK',
        'Select All Blocks or a valid Bashundhara residential block (A-M).'
      );
    }
    if (
      body.latitude === undefined ||
      body.latitude === null ||
      body.latitude === '' ||
      body.longitude === undefined ||
      body.longitude === null ||
      body.longitude === '' ||
      (typeof body.latitude === 'string' && !body.latitude.trim()) ||
      (typeof body.longitude === 'string' && !body.longitude.trim()) ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return validationError(
        res,
        'INVALID_SOS_COORDINATES',
        'Provide valid latitude and longitude coordinates.'
      );
    }
    if (
      body.radius_meters === undefined ||
      body.radius_meters === null ||
      body.radius_meters === '' ||
      (typeof body.radius_meters === 'string' &&
        !body.radius_meters.trim()) ||
      !Number.isSafeInteger(radiusMeters) ||
      radiusMeters <= 0
    ) {
      return validationError(
        res,
        'INVALID_SOS_RADIUS',
        'Provide a positive whole-number radius in meters.'
      );
    }

    try {
      const result = await SafetyService.broadcastSos({
        title,
        hazardType,
        block,
        description,
        latitude,
        longitude,
        radiusMeters,
        userId: req.user.id,
        req
      });
      return res.status(201).json({
        success: true,
        message: `Emergency SOS broadcast to ${result.notifiedCount} resident(s).`,
        data: result
      });
    } catch (error) {
      next(error);
    }
  }

  static async createIncident(req, res, next) {
    if (req.user.isSynced !== true) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'PROFILE_SYNC_REQUIRED',
          message:
            'Please synchronize your citizen profile before reporting a safety incident.'
        }
      });
    }

    const body = req.body || {};
    const incidentType = body.incident_type;
    const severity = body.severity;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const description =
      typeof body.description === 'string' ? body.description.trim() : '';
    const block = body.block;
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);

    if (!INCIDENT_TYPES.has(incidentType)) {
      return validationError(
        res,
        'INVALID_INCIDENT_TYPE',
        'Choose a supported fire or safety incident type.'
      );
    }
    if (!SEVERITIES.has(severity)) {
      return validationError(
        res,
        'INVALID_INCIDENT_SEVERITY',
        'Choose a supported incident severity.'
      );
    }
    if (!title || title.length > 200) {
      return validationError(
        res,
        'INVALID_INCIDENT_TITLE',
        'An incident title is required and must not exceed 200 characters.'
      );
    }
    if (!description || description.length > 5000) {
      return validationError(
        res,
        'INVALID_INCIDENT_DESCRIPTION',
        'An incident description is required and must not exceed 5,000 characters.'
      );
    }
    if (!VALID_BLOCKS.has(block)) {
      return validationError(
        res,
        'INVALID_INCIDENT_BLOCK',
        'Select a valid Bashundhara residential block (A-M).'
      );
    }
    if (
      body.latitude === undefined ||
      body.latitude === null ||
      body.latitude === '' ||
      body.longitude === undefined ||
      body.longitude === null ||
      body.longitude === '' ||
      (typeof body.latitude === 'string' && !body.latitude.trim()) ||
      (typeof body.longitude === 'string' && !body.longitude.trim()) ||
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return validationError(
        res,
        'INVALID_INCIDENT_COORDINATES',
        'Provide valid latitude and longitude coordinates.'
      );
    }

    const locationDescription =
      body.location_description === undefined ||
      body.location_description === null ||
      body.location_description === ''
        ? null
        : typeof body.location_description === 'string'
          ? body.location_description.trim()
          : undefined;
    if (
      locationDescription === undefined ||
      (locationDescription && locationDescription.length > 500)
    ) {
      return validationError(
        res,
        'INVALID_INCIDENT_LOCATION',
        'Location details must be text no longer than 500 characters.'
      );
    }

    const occurrenceTime = body.occurrence_time
      ? new Date(body.occurrence_time)
      : new Date();
    if (
      Number.isNaN(occurrenceTime.getTime()) ||
      occurrenceTime.getTime() > Date.now() + 5 * 60 * 1000
    ) {
      return validationError(
        res,
        'INVALID_OCCURRENCE_TIME',
        'Provide a valid incident time that is not in the future.'
      );
    }

    try {
      const incident = await SafetyService.createIncident({
        userId: req.user.id,
        incidentData: {
          incident_type: incidentType,
          severity,
          title,
          description,
          latitude,
          longitude,
          location_description: locationDescription,
          block,
          occurrence_time: occurrenceTime.toISOString()
        },
        req
      });

      return res.status(201).json({
        success: true,
        message:
          'Safety incident recorded. CivicConnect is not an emergency dispatch service; call 999 for active emergencies.',
        data: { incident }
      });
    } catch (error) {
      next(error);
    }
  }

  static async getMyIncidents(req, res, next) {
    if (req.user.isSynced !== true) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'PROFILE_SYNC_REQUIRED',
          message:
            'Please synchronize your citizen profile to view safety reports.'
        }
      });
    }

    try {
      const incidents = await SafetyService.getMyIncidents(req.user.id);
      return res.status(200).json({
        success: true,
        data: { incidents, count: incidents.length }
      });
    } catch (error) {
      next(error);
    }
  }

  static async getSafetyMap(req, res, next) {
    try {
      const map = await SafetyService.getSafetyMap();
      return res.status(200).json({
        success: true,
        data: map
      });
    } catch (error) {
      next(error);
    }
  }

  static async getEmergencyResources(req, res, next) {
    try {
      const resources = await SafetyService.getVerifiedEmergencyResources();
      return res.status(200).json({
        success: true,
        data: { resources, count: resources.length }
      });
    } catch (error) {
      next(error);
    }
  }

  static async getHydrants(req, res, next) {
    try {
      const hydrants = await SafetyService.getHydrants();
      return res.status(200).json({
        success: true,
        data: { hydrants, count: hydrants.length }
      });
    } catch (error) {
      next(error);
    }
  }

  static async updateHydrantServiceDates(req, res, next) {
    const hydrantId = req.params.hydrantId;
    if (!UUID_PATTERN.test(hydrantId || '')) {
      return validationError(
        res,
        'INVALID_HYDRANT_ID',
        'Provide a valid hydrant ID.'
      );
    }

    const { last_serviced_at, next_service_due } = req.body || {};
    if (
      !ISO_DATE_PATTERN.test(last_serviced_at || '') ||
      !ISO_DATE_PATTERN.test(next_service_due || '')
    ) {
      return validationError(
        res,
        'INVALID_SERVICE_DATES',
        'Provide valid YYYY-MM-DD dates for both last_serviced_at and next_service_due.'
      );
    }

    try {
      const hydrant = await SafetyService.updateHydrantServiceDates({
        hydrantId,
        lastServicedAt: last_serviced_at,
        nextServiceDue: next_service_due,
        userId: req.user.id,
        req
      });
      return res.status(200).json({
        success: true,
        message: 'Hydrant service dates updated successfully.',
        data: { hydrant }
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = SafetyController;