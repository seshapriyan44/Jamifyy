const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cache-Control': 'no-store',
} as const;

export function GET(): Response {
  const youtubeApiKey = process.env.YOUTUBE_API_KEY?.trim();

  return Response.json(
    {
      status: 'ok',
      service: 'jamify',
      version: '1.0.0',
      integrations: {
        firebase: true,
        youtube: Boolean(youtubeApiKey && youtubeApiKey !== 'MY_YOUTUBE_API_KEY'),
        spotify: false,
      },
    },
    {
      status: 200,
      headers: SECURITY_HEADERS,
    },
  );
}
