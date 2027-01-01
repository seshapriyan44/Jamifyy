const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cache-Control': 'no-store',
} as const;

// Future enhancement placeholder: Spotify link metadata resolver (tracks, albums, playlists)
export function POST(): Response {
  return Response.json(
    {
      error: 'Spotify URL importing is not available yet.',
      code: 'NOT_IMPLEMENTED',
    },
    {
      status: 501,
      headers: SECURITY_HEADERS,
    },
  );
}
