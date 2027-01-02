# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Allow operators to retry eligible jobs with a failed original transcription and no saved original.
- Record transcription failure steps and allowlisted error details in the worker journal.
- Add paragraph breaks to long transcript turns in the dashboard and downloads, with an idle-queue command to reformat published revisions.
- Read upcoming meetings, history, details, and transcripts over MCP using revocable API keys created in Accounts.
- Join scheduled meetings immediately from the dashboard, with live queue and activity status.
- Re-label a stored Google Meet transcript through an operator command, with revision rollback.
- Delete meetings, recordings, and transcripts from History, with confirmation and retry support.
- Initial project setup
- Multi-platform meeting bot support (Google Meet, Microsoft Teams, Zoom)
- RESTful API endpoints for meeting management
- Docker containerization support
- Graceful shutdown handling
- Prometheus metrics integration
- Stealth mode browser automation
- Single job execution system
- Recording functionality with duration limits
- Calendar and participant hints for Whisper, with Google Meet, Microsoft Teams, and Zoom display names where speaking overlap supports a match.

### Changed
- Show all retained meeting executions in paginated History and remove the default date cutoff from MCP history.
- Number transcript speaker names by matched talk time when several diarized speakers match the same participant.
- Google Meet admission uses the keyboard for guest prompts, name entry, and joining.

### Deprecated
- N/A

### Removed
- N/A

### Fixed
- Keep Whisper segment timings when original transcription cannot align words for an individual segment.
- Reuse the active bot when a calendar edit changes an overlapping meeting identity in the same room.
- Allow a quarter second on either side of Google Meet's talking indicator to recover speaker names on short turns.
- Route the production WhisperX stages to the m5 GPU host from uvm.
- Record the Google Meet stage while the People panel remains open for participant detection.

### Security
- N/A

## [1.0.0] - 2024-01-01

### Added
- Initial release of Meeting Bot
- Support for Google Meet automation
- Support for Microsoft Teams automation  
- Support for Zoom automation
- Express.js web server with RESTful API
- Playwright-based browser automation
- Job store for single execution management
- Recording task implementation
- Docker and Docker Compose configuration
- TypeScript implementation with strict typing
- Winston logging integration
- Environment-based configuration
- Graceful shutdown handling
- Prometheus metrics endpoint
- Comprehensive error handling
- Middleware for file uploads
- Authentication utilities
- String and recording name utilities
- Resilience and retry mechanisms

### Technical Details
- Built with Node.js and TypeScript
- Uses Playwright for browser automation
- Express.js for web server functionality
- Docker for containerization
- ESLint for code quality
- Comprehensive type definitions

---

## Version History

- **1.0.0** - Initial release with core functionality
- **Unreleased** - Development version with ongoing improvements

## Release Notes

### Version 1.0.0
This is the initial release of Meeting Bot, providing a solid foundation for automated meeting management across multiple platforms. The release includes:

- Complete API for joining meetings on Google Meet, Microsoft Teams, and Zoom
- Robust browser automation with anti-detection measures
- Containerized deployment with Docker
- Comprehensive error handling and logging
- Single job execution system to prevent conflicts
- Recording capabilities with configurable duration limits

### Future Releases
Planned features for upcoming releases include:

- Additional meeting platform support
- Enhanced monitoring and analytics
- Improved stealth capabilities
- Advanced recording options
- Webhook integrations
- User management and authentication
- API rate limiting and quotas

---

## Contributing to the Changelog

When contributing to this project, please update the changelog by adding entries under the `[Unreleased]` section following the format above. When a new version is released, move the unreleased changes to the new version section.

### Changelog Entry Types

- **Added** for new features
- **Changed** for changes in existing functionality
- **Deprecated** for soon-to-be removed features
- **Removed** for now removed features
- **Fixed** for any bug fixes
- **Security** for security vulnerability fixes 