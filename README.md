# CivicConnect — Bashundhara R/A Civic Governance & Emergency Response Platform

**CivicConnect** is a full-stack, role-based civic issue reporting, community coordination, and public safety platform designed for **Bashundhara Residential Area, Dhaka** — bridging residents (**Citizens**), the **Bashundhara Welfare Association (BWA)**, and **Dhaka North City Corporation (DNCC)**.

---

## Key Features

### 1. Three Role-Based Portals
* **Citizen Portal (`/citizen/index.html`)**
  * Submit geo-tagged civic issue reports (Drainage, Road Damage, Streetlights, Waste Management, Water Supply, etc.) with automatic **nearby duplicate clustering** to prevent redundant tickets.
  * View verified neighborhood issues on an interactive **Community Reports Map** and cast **Neighbor Upvotes** (`👍`) to help prioritize urgent fixes.
  * Explore the **Fire & Public Safety Map** showing live fire/hazard incidents and municipal water hydrant locations with service dates.
  * Receive real-time **Emergency SOS Banners**, **Community Event** alerts, and status-change notifications, with one-click **Event RSVP (`Going`)**.
* **BWA Moderator Portal (`/bwa/index.html`)**
  * Triage incoming citizen submissions: verify legitimate reports (publishing them to the public map), request clarification, or reject duplicates/spam.
  * Track **SLA Escalation Timers** highlighting overdue reports that need immediate attention or escalation to DNCC.
  * Manage local **Fire Safety & Hydrant** records and broadcast block-specific or neighborhood-wide **Emergency SOS Alerts**.
  * Schedule **Community Events & Emergency Drills** with automatic citizen notifications and live attendee RSVP counters (`👥 Going`).
* **DNCC Municipal Portal (`/dncc/index.html`)**
  * Review BWA-verified and escalated municipal infrastructure tickets with **SLA breach indicators**.
  * Assign field crews, update resolution statuses (`In Progress`, `Resolved`), and close the feedback loop back to citizens.
  * Monitor neighborhood-wide safety telemetry, hydrant readiness, and issue resolution metrics.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend** | Node.js, Express.js |
| **Database** | PostgreSQL (Supabase) with relational schema (`users`, `roles`, `user_roles`, `reports`, `report_upvotes`, `safety_incidents`, `hydrants`, `community_events`, `event_rsvps`, `notifications`) |
| **Authentication** | JWT Bearer Tokens + Role-Based Access Control (RBAC) middleware (`CITIZEN`, `BWA_ADMIN`, `DNCC_ADMIN`) |
| **Frontend** | Vanilla HTML5, CSS3, JavaScript (ES6+), Leaflet.js + OpenStreetMap |

---

## Project Structure

```text
CivicConnect/
├── backend/
│   ├── src/
│   │   ├── config/          # Database pool & environment config
│   │   ├── controllers/     # HTTP request handlers (auth, reports, safety, events, notifications)
│   │   ├── middleware/      # JWT verification & role authorization guards
│   │   ├── routes/          # Express REST API route definitions
│   │   ├── services/        # Core business logic, SQL queries, SLA & clustering logic
│   │   └── server.js        # Express app entry point & static frontend host
│   ├── .env.example
│   └── package.json
├── database/
│   └── schema.sql           # Complete PostgreSQL schema, indexes, and seed roles
└── frontend/
    ├── index.html           # Landing & unified login/registration portal
    ├── citizen/index.html   # Citizen dashboard, maps, upvotes, RSVPs, SOS banner
    ├── bwa/index.html       # BWA moderation queue, SLA timers, events, SOS broadcaster
    └── dncc/index.html      # DNCC municipal resolution & city-wide operations portal