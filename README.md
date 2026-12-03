# CivicConnect - Community Issue Reporting & Public Safety Platform
### Exclusive to Bashundhara Residential Area (Bashundhara R/A), Dhaka, Bangladesh

---

## 1. Project Overview
**CivicConnect** is a full-stack, database-driven community issue reporting and public safety management platform engineered exclusively for the residents and governing bodies of Bashundhara Residential Area (Bashundhara R/A), Dhaka.

The platform provides a unified civic portal while maintaining strict administrative separation between two independent authorities:
1. **Bashundhara Welfare Association (BWA):** Internal community governance, local maintenance, report verification, and escalation.
2. **Dhaka North City Corporation (DNCC):** Statutory municipal authority handling large-scale drainage, arterial roads, and municipal waste management.

In addition to civic complaints, CivicConnect features a dedicated **Fire Safety & Hazard Management Module** for logging verified safety risks, danger zone perimeters, and locating emergency resources.

---

## 2. Technology Stack

- **Frontend:**
  - HTML5, CSS3, Vanilla JavaScript (Modern ES6+)
  - Direct DOM manipulation (No front-end framework dependencies)
  - Leaflet.js & OpenStreetMap (Geospatial mapping)
  - Chart.js (Analytics & metrics)
- **Backend:**
  - Node.js (v20+) & Express.js
  - RESTful API Architecture
  - `serverless-http` for Netlify Functions deployment
  - Centralized error handling and request logging (`morgan`)
- **Database & Storage:**
  - PostgreSQL (Supabase Free Tier)
  - Supabase Storage Free Tier (Secure photographic evidence storage)
  - Relational schema with UUID primary keys and foreign key constraints
- **Deployment:**
  - Netlify Free Tier (Static frontend + Serverless backend functions)

---

## 3. Directory Structure

```
civicconnect/
│
├── frontend/                     # Pure Vanilla HTML5/CSS3/JavaScript Frontend
│   ├── index.html                # Platform landing & portal selector
│   ├── login.html                # Unified login with role selector
│   ├── register.html             # Resident registration (Block A-M)
│   ├── citizen/                  # Citizen portal interface
│   ├── bwa/                      # BWA Moderator dashboard
│   ├── dncc/                     # City Corporation (DNCC) dashboard
│   ├── admin/                    # Platform Administrator console
│   ├── css/
│   │   └── styles.css            # Custom CSS styling (responsive, modern)
│   ├── js/
│   │   ├── api.js                # Reusable Fetch API HTTP client
│   │   └── main.js               # Page initialization & health status logic
│   └── assets/                   # Static images, icons, and logos
│
├── backend/                      # Express.js REST API Backend
│   ├── src/
│   │   ├── config/
│   │   │   └── env.js            # Environment config & safe fallbacks
│   │   ├── routes/
│   │   │   └── health.routes.js  # GET /api/health endpoint
│   │   ├── controllers/          # Request handling logic
│   │   ├── services/             # Business logic layer
│   │   ├── middleware/
│   │   │   ├── errorHandler.js   # Centralized error formatting
│   │   │   └── notFoundHandler.js# 404 handler
│   │   ├── validators/           # Payload & geographic validators
│   │   └── utils/                # Helper functions
│   ├── netlify/
│   │   └── functions/
│   │       └── api.js            # Netlify Serverless Function wrapper
│   ├── app.js                    # Express application configuration
│   ├── server.js                 # Local server entry point (port 5000)
│   └── package.json              # Backend dependencies and scripts
│
├── database/                     # PostgreSQL Migrations & Schemas
│   ├── schema.sql                # 20 relational database tables & indexes
│   ├── seed.sql                  # Initial roles, authorities, and categories
│   └── migrations/               # Incremental schema evolution scripts
│
├── docs/                         # Engineering Documentation
│   ├── FRS.md                    # Functional Requirements Specification
│   ├── ERD.md                    # Entity-Relationship Diagram & dictionary
│   ├── API-documentation.md      # REST API endpoints & schemas
│   └── test-cases.md             # Quality assurance and verification tests
│
├── netlify.toml                  # Netlify deployment & redirect rules
├── .env.example                  # Environment variable template
├── .gitignore                    # Version control exclusion rules
└── README.md                     # Project documentation (this file)
```

---

## 4. Local Development & Installation Instructions

### Prerequisites
- Node.js (v18.0.0 or higher recommended)
- Git

### Installation Steps

1. **Clone the repository:**
   ```bash
   git clone <repo-url>
   cd CivicConnect
   ```

2. **Install backend dependencies:**
   ```bash
   cd backend
   npm install
   ```

3. **Configure Environment Variables:**
   - Copy `.env.example` to `.env`:
     ```bash
     cp .env.example .env
     ```
   - For local foundation testing, default values in `backend/src/config/env.js` allow the health check to run immediately without requiring Supabase credentials.

4. **Start the backend server:**
   ```bash
   npm run dev
   # Server will start at http://localhost:5000
   ```

5. **Open the frontend:**
   - Simply open `frontend/index.html` in your browser, or serve it using any local static file server (such as Live Server in VS Code, or `npx serve frontend`).

---

## 5. Environment Variables

The project uses the following environment variables (detailed in `.env.example`):

| Variable | Description | Default / Example |
|----------|-------------|-------------------|
| `PORT` | Local Express server port | `5000` |
| `NODE_ENV` | Runtime environment (`development` / `production`) | `development` |
| `CLIENT_URL` | Allowed origin for CORS | `http://localhost:3000` or `*` |
| `SUPABASE_URL` | Supabase project URL (Free Tier) | `https://xyz.supabase.co` |
| `SUPABASE_ANON_KEY` | Supabase public anonymous API key | Public token |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase private administrative key (Server-only!) | Private token |
| `DATABASE_URL` | Direct PostgreSQL connection string | `postgresql://...` |
| `JWT_SECRET` | Secret key for signing authentication tokens | 32+ character random string |
| `ENFORCE_GEO_RESTRICTION` | Validate submissions against Bashundhara R/A bounds | `true` |

---

## 6. Current Development Status & Roadmap

### Phase 1: Foundation (COMPLETED)
- [x] Complete project folder structure.
- [x] Express.js modular backend setup with request logging (`morgan`).
- [x] Centralized error-handling and 404 middleware.
- [x] Health check endpoint (`GET /api/health`).
- [x] Netlify Functions serverless wrapper (`backend/netlify/functions/api.js`).
- [x] PostgreSQL relational database schema (20 entities) & seed data.
- [x] Comprehensive documentation (FRS, ERD, API docs, Test plan).
- [x] Modern, responsive frontend foundation with dynamic health check monitor.

### Next Recommended Phases:
- **Phase 2:** Authentication & RBAC (Citizen registration, login, role separation for BWA, DNCC, and Admin).
- **Phase 3:** Geographic Boundary Module & Bashundhara Polygon Validation.
- **Phase 4:** Civic Issue Reporting (F01) & Interactive Map (F02) with Leaflet.
- **Phase 5:** BWA Moderation (F04) & Inter-Authority Handoff to DNCC (F05).
- **Phase 6:** Public Safety, Fire Hazard Reporting (F11), Danger Zones (F12), & Resource Locator (F13).
- **Phase 7:** Analytics Dashboard (F09) with Chart.js.
