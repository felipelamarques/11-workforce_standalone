# Workforce Planning — Standalone Edition

A browser-based workforce planning application designed to
consolidate spreadsheet data, automate reporting, and support
resource allocation analysis through local processing.

## Project Status

**Early development — v0.1.0 foundation**

The initial standalone HTML build has been validated.
Spreadsheet processing, consolidation, and reporting features
are under development.

## Project Overview

Workforce Standalone aims to provide a lightweight and portable
solution for workforce planning and operational data analysis.

The application is designed to execute directly in a web browser,
without requiring a backend server, Python installation,
or desktop executable.

## Planned Features

- Spreadsheet import and validation
- Data normalization and consolidation
- Workforce capacity analysis
- Resource allocation analysis
- Availability analysis
- Monthly reports and indicators
- Interactive dashboards
- Data mapping and transformation
- Excel and CSV export
- Offline operation
- Single-file HTML distribution

## Technology Stack

| Technology | Purpose |
|---|---|
| React | User interface |
| TypeScript | Application and processing logic |
| Vite | Development and build tooling |
| ESLint | Code validation |
| Vite SingleFile | Standalone HTML generation |
| Vitest | Planned automated testing |
| GitHub Actions | Planned continuous integration |
| Dependabot | Dependency maintenance |
| CodeQL | Planned security analysis |

## Architecture

The application follows a client-side architecture.

```text
Spreadsheet files
       |
       v
Import and validation
       |
       v
Data normalization
       |
       v
Consolidation engine
       |
       v
Dashboards and reports
       |
       v
File export
```

All business data is intended to be processed locally
within the user's browser.

## Development

### Prerequisites

- Git
- Node.js compatible with the installed Vite version
- npm
- Modern web browser

### Clone the repository

```bash
git clone https://github.com/felipelamarques/11-workforce_standalone.git
cd 11-workforce_standalone
```

### Install dependencies

```bash
npm ci
```

### Start the development server

```bash
npm run dev
```

### Run code validation

```bash
npm run lint
```

### Generate standalone build

```bash
npm run build
```

## Standalone Execution

The production build generates:

```text
dist/index.html
```

Open this file directly in a compatible web browser.

The initial HTML interface does not require a running
backend server or Node.js installation on the end-user device.

Offline compatibility will be tested as new features are added.

## Version Control

The project follows GitHub Flow and Conventional Commits.

- `main`: Stable version
- `feature/*`: New features
- `fix/*`: Bug fixes
- `refactor/*`: Code improvements
- `docs/*`: Documentation
- `chore/*`: Maintenance
- `hotfix/*`: Urgent fixes

Changes are integrated through pull requests using squash merges.

## Security and Data Privacy

- Client-side processing architecture
- No intentional external transmission of imported spreadsheets
- No hardcoded credentials
- Secret Protection and Push Protection
- Dependency vulnerability monitoring
- Real operational data excluded from version control
- Synthetic datasets for public automated tests

No confidential or proprietary datasets are distributed
with this repository.

## Roadmap

- [x] Initialize React and TypeScript
- [x] Configure Vite
- [x] Generate standalone HTML proof of concept
- [ ] Configure automated tests
- [ ] Configure continuous integration
- [ ] Implement application interface
- [ ] Implement spreadsheet import
- [ ] Implement consolidation engine
- [ ] Implement monthly reports
- [ ] Implement Excel and CSV export
- [ ] Validate complete offline operation
- [ ] Publish stable release v1.0.0

## Author

Felipe Lucas Andrade Marques

GitHub: https://github.com/felipelamarques