<div align="center">
  <img src="public/brand/horizontal logo.png" alt="Jamify Logo" width="200" />

  <p><strong>Listen together. Anywhere.</strong></p>

  <p>
    A collaborative music listening experience.
    Create rooms, share queues, and listen together.
  </p>

  <p>
    <img src="https://img.shields.io/badge/version-1.0.0-C9F23D?style=for-the-badge" />
    <img src="https://img.shields.io/badge/status-initial%20release-222222?style=for-the-badge" />
  </p>
</div>

Built around YouTube playback, Jamify brings a shared listening experience to your browser with real-time room synchronization and a custom music-focused interface.

## Features

- **Listening Rooms** - Create or join rooms using a unique 6-character room code.
- **Synchronized Playback** - Listen together with shared play, pause, seek, and track controls.
- **Shared Queue** - Search for YouTube music and add tracks to the room's queue.
- **Host Controls** - Hosts manage playback and the listening session.
- **Participant Management** - View participants, disconnect listeners, and transfer host privileges.
- **Audio Presentation** - Switch between video and vinyl-inspired visual presentation modes.
- **Real-time Updates** - Room activity, participants, queue, and playback state synchronize across devices.
- **Responsive Interface** - Designed for desktop, tablets, and mobile devices.
- **Guest Access** - Join using a temporary identity without creating a traditional account.

## Tech Stack

| Technology | Purpose |
|---|---|
| React 19 | Frontend |
| TypeScript | Application logic |
| Vite | Development and build |
| Tailwind CSS | Styling |
| Firebase Authentication | Anonymous authentication |
| Cloud Firestore | Real-time room data |
| YouTube Data API v3 | Music search |
| YouTube IFrame Player API | Playback |
| Vercel | Deployment |

## Getting Started

### Prerequisites

- Node.js
- Bun
- A Firebase project with Anonymous Authentication enabled and Cloud Firestore configured.
- A YouTube Data API v3 key.

### Installation

```bash
git clone https://github.com/seshapriyan44/Jamify.git
cd Jamify
bun install
```

### Environment Variables

Create a `.env` file in the project root using `.env.example` as a reference.

Configure the following variables:

```env
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=
VITE_FIREBASE_PROJECT_ID=
VITE_FIREBASE_APP_ID=
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_STORAGE_BUCKET=

YOUTUBE_API_KEY=
```

Firebase `VITE_` configuration values are used by the client. The YouTube API key is server-side only and should never be exposed in frontend code.

### Run Locally

```bash
npm run dev
```

### Production Build

```bash
npm run build
```

## Project Status

**Version:** 1.0.0  
**Status:** Initial Release Preparation

Jamify is actively evolving. Future development plans include playlist importing, advanced queue management, real-time room chat, listening history, visualizers, and additional social features.

## Important Notes

- Playback uses the official YouTube IFrame Player API.
- Playback synchronization is best-effort and depends on network conditions and browser restrictions.
- Background playback availability depends on the browser and device.
- Spotify playlist and track integration is planned for a future release.

## License

License information to be added.

---

**Seshapriyan built it. KAV named it.**
