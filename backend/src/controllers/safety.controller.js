const SafetyService = require('../services/safety.service');

const VALID_BLOCKS = new Set(
  Array.from({ length: 13 }, (_, index) =>
    `Block ${String.fromCharCode(65 + index)}`
  )
);
const INCIDENT_TYPES = new Set([
  'FIRE_OUTBREAK',
  'GAS_LEAK',
  'ELECTRICAL_HAZARD',
  'BLOCKED_FIRE_ACCESS'
]);
const SEVERITIES = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

function validationError(res, code, message) {
  return res.status(400).json({
    success: false,
    error: { code, message }
  });
}

class SafetyController {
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
}

module.exports = SafetyController;
