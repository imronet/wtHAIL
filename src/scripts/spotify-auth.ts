import dotenv from 'dotenv';
import http from 'node:http';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fetch as undiciFetch } from 'undici';

dotenv.config();

const REDIRECT_URI = 'http://127.0.0.1:8888/callback';
const SCOPES = 'user-read-currently-playing user-read-playback-state';

interface SpotifyTokenReply {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
}

async function main(): Promise<void> {
  const rl = readline.createInterface({ input, output });

  let clientId = process.env.SPOTIFY_CLIENT_ID?.trim() ?? '';
  let clientSecret = process.env.SPOTIFY_CLIENT_SECRET?.trim() ?? '';

  if (!clientId) {
    clientId = (await rl.question('Enter your SPOTIFY_CLIENT_ID: ')).trim();
  }
  if (!clientSecret) {
    clientSecret = (await rl.question('Enter your SPOTIFY_CLIENT_SECRET: ')).trim();
  }
  rl.close();

  if (!clientId || !clientSecret) {
    console.error('Both SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are required.');
    process.exit(1);
  }

  const authUrl = new URL('https://accounts.spotify.com/authorize');
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('scope', SCOPES);
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);

  console.log('\n=== wtHIAL Spotify OAuth2 Setup ===');
  console.log(`1. Ensure "${REDIRECT_URI}" is added to your Spotify App Redirect URIs.`);
  console.log('2. Open the following URL in your browser and authorize the app:\n');
  console.log(authUrl.toString());
  console.log('\nWaiting for callback on http://127.0.0.1:8888/callback ...\n');

  const server = http.createServer(async (req, res) => {
    if (!req.url || !req.url.startsWith('/callback')) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const reqUrl = new URL(req.url, 'http://127.0.0.1:8888');
    const code = reqUrl.searchParams.get('code');
    const error = reqUrl.searchParams.get('error');

    if (error || !code) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end(`Authorization failed: ${error ?? 'missing code'}`);
      console.error(`Authorization failed: ${error ?? 'missing code'}`);
      server.close();
      process.exit(1);
    }

    try {
      const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
      });

      const tokenResponse = await undiciFetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${credentials}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      });

      if (!tokenResponse.ok) {
        const errText = await tokenResponse.text();
        throw new Error(`HTTP ${tokenResponse.status}: ${errText}`);
      }

      const tokens = (await tokenResponse.json()) as SpotifyTokenReply;

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(
        '<h1>wtHIAL Spotify Auth Success!</h1><p>You can close this tab and check your terminal.</p>',
      );

      console.log('Success! Copy this line into your .env file:\n');
      console.log(`SPOTIFY_REFRESH_TOKEN=${tokens.refresh_token}\n`);
      server.close();
      process.exit(0);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Token exchange failed. Check terminal for details.');
      console.error('Token exchange failed:', err);
      server.close();
      process.exit(1);
    }
  });

  server.listen(8888, '127.0.0.1');
}

void main();
