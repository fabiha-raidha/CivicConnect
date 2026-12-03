# Functional Requirements Specification (FRS)
## Project: CivicConnect
**Target Deployment Area:** Bashundhara Residential Area (Bashundhara R/A), Dhaka, Bangladesh

---

## 1. Introduction & Core Objective
CivicConnect is a localized community reporting and public safety web platform engineered specifically for Bashundhara Residential Area (Bashundhara R/A). It bridges the gap between residents and administrative authorities by introducing structured reporting, verifiable evidence collection, geographic perimeter enforcement, and role-based jurisdictional separation.

---

## 2. Distinct Administrative Authorities & Jurisdictional Boundaries
A key requirement of CivicConnect is maintaining strict separation of powers between:
1. **Bashundhara Welfare Association (BWA):**
   - The primary residential community governance body.
   - Manages internal security gates, neighborhood upkeep, local street lights, community announcements, and initial complaint triage.
   - BWA moderators verify community submissions, reject spam/invalid complaints, and escalate municipal-scale issues to the City Corporation.
2. **City Corporation Authority (DNCC - Dhaka North City Corporation):**
   - The statutory municipal authority responsible for heavy civic infrastructure: major drainage, arterial road carpeting, municipal solid waste disposal, and large-scale public health programs.
   - Operates its own dashboard.
   - **Jurisdictional Rule:** BWA administrators cannot officially close or resolve complaints transferred to DNCC; conversely, DNCC officers cannot override internal BWA community decisions.

---

## 3. Geographic Restriction Module
- **Enforcement Area:** Exclusively within Bashundhara R/A (Blocks A through M, including key landmarks such as Evercare Hospital, Independent University Bangladesh [IUB], North South University [NSU], 300 Feet link road perimeter).
- **Backend Validation:** Coordinate pairs `(latitude, longitude)` must fall within the configured Bashundhara bounding polygon before being saved into the database. Frontend map validation acts as a helper, but backend validation is mandatory.

---

## 4. Specification of the 13 Functional Modules

### F01 – Community Issue Reporting and Submission
- Residents can submit issues with title, detailed description, category, specific Bashundhara block (A–M), GPS pin, and photo attachments.
- Automatic generation of tracking reference code (e.g. `CC-2026-0001`).

### F02 – Geospatial Issue Discovery
- Interactive map powered by Leaflet.js and OpenStreetMap.
- Colored map pins reflecting status (Submitted = Yellow, Verified = Blue, In Progress = Orange, Resolved = Green).

### F03 – Advanced Report Search and Filtering
- Multi-parameter filtering by block, category, status, date range, and keyword search.

### F04 – Report Verification and Moderation
- BWA moderator workflow to mark reports as `Verified`, `Rejected` (with mandatory reason), or `Info_Requested`.

### F05 – Complaint Assignment and Escalation
- Formal handoff of verified complaints from BWA to DNCC with transfer notes and audit tracking.

### F06 – Issue Lifecycle and Resolution Management
- Standard status progression:
  `Submitted` -> `Under Review` -> `Verified` -> `Assigned` -> `In Progress` -> `Resolved` -> `Closed`.
- Support for `Rejected` and `Reopened`.
- Immutable status history log for every state transition.

### F07 – Community Engagement and Feedback
- Threaded public comments and internal administrative notes.
- "Support" (upvote) system to gauge community impact.
- 1–5 star rating and feedback upon issue resolution.

### F08 – Notification and Alert Management
- In-app notification center notifying citizens when status updates occur or when official feedback is requested.

### F09 – Analytics and Performance Monitoring
- Authority-specific metrics: resolution times, complaint distribution across blocks, most active categories, unresolved backlogs.

### F10 – User Profile and Personal Report Management
- Resident profile dashboard tracking personal submissions, upvoted issues, and personal notification preferences.

### F11 – Fire Incident and Safety Hazard Reporting
- Dedicated emergency/hazard reporting form (gas leaks, electrical short circuits, fire outbreaks, blocked road access).
- Prominent advisory that CivicConnect is not an emergency dispatch replacement (e.g., dial 999 for active emergencies).

### F12 – Danger Zone Mapping and Hazard Identification
- Visual representation of authorized, verified danger perimeters.
- Strict authorization rule: Citizen reports never automatically convert into public danger zones without verified authority approval.

### F13 – Emergency Access and Safety Resource Locator
- Verified local directory of emergency infrastructure (Evercare Hospital, Kurmitola Fire Station, local security booths, designated assembly fields).
