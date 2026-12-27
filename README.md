This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Circuits

`?circuit=amplify`, `?circuit=lambda`, `?circuit=s3` and `?circuit=strip` open a circuit, as do the numbers 01 to 04. The
`[` and `]` keys switch between them. They are defined in `lib/circuits.ts`. A new one also needs a
migration that adds its id to the check on `lap_times.circuit`.

Each circuit runs through its own district: Midtown, Harbour, Beachfront or Las Vegas. The Las Vegas one,
the Neon Strip, passes the Sphere, the Venetian, Caesars Palace, the MGM Grand and the High Roller
(`VEGAS` in `lib/world.ts`). Players pick one with `N` or
**Map and time of day**, and switch between day and night with `T`. Neither changes how the cars drive.
`lib/world.ts` lays out the buildings, side streets, traffic and people, `lib/street-shapes.ts` builds the
vehicles, trees and so on, and `app/city.tsx` draws it all. Every sign and shop name is made up.

## Cars

Players pick a car and its paint with the `C` key or **Change car**, which pauses the race. The choice is
kept in the browser. All cars drive the same, so lap times can be compared. `lib/garage.ts` lists the models
and paints, and `lib/car-shapes.ts` builds the bodies from a few curves per model.

## Backend

Anyone can watch. To race, players register with an email address, which they have to confirm, and a
password. Every lap they finish is saved to
the `lap_times` table in Postgres (`migrations/`) with the car's path, about 30 KB a lap at 60 frames
a second. Players can only see and change their own rows. Each circuit's top 10 is public, and so are
the paths of its five fastest players, which replay as ghost cars.
The database and sign-in run on AWS Amplify Gen 3, configured in `amplify.jsonc`.

- `npm run dev` runs the game on its own: no sign-in, and the best lap and its
  ghost stay in the browser. **Race friends** works between windows on the same computer.
- `aws amplifygen3 local run` runs the game with a local backend. It needs Docker.
- `aws amplifygen3 deploy` deploys the game and its backend to the `preview` environment.

### Commentary

After every lap, the game sends the lap time and whether it's a new best to `/api/commentary`, which asks a
model on Amazon Bedrock for a line. HANK and PIXEL take turns, and also call the start, boosts, drifts and
close moments with the pacer. Lines are under 22 characters. One that is too long goes back to be shortened,
up to twice, and isn't shown if it's still too long.

Each line is one to three billed calls, with at least three seconds between one player's lines. Only
signed-in players get them, and there is no commentary until a model is set. Amazon Nova Lite works without
any agreement:

- **`npm run dev`:** put `AI_MODEL_ID=us.amazon.nova-lite-v1:0` in `.env.local`. It uses your own AWS login.
- **Deployed:** connect the model, then deploy again. `<account>` is your AWS account number:

  ```bash
  aws amplifygen3 integration connect bedrock --name race_ai --app amp-racer --env preview --arn arn:aws:bedrock:us-east-1:<account>:inference-profile/us.amazon.nova-lite-v1:0
  ```

Claude models work too, such as `global.anthropic.claude-opus-5-5`. The AWS account needs a Claude quota above
zero (Service Quotas, Amazon Bedrock), and one message sent to the model in the Bedrock console first. A
connected model can't be changed: remove the integration and connect the new one.

### Players and groups

Anyone can register on the site. They get an email with a link and can race once they open it. The driver
name they choose is public.

The built-in sender sends at most 100 of these emails a day (password resets included), counted across
your AWS account in that Region. For more, set your own mail server in `backend.auth.platform.customEmail.smtp`
in `amplify.jsonc`.

Signed-in players can open **Groups** to start a private group and copy its invite link. Anyone who opens
the link can register or sign in, then join. A group has its own leaderboard and ghosts, which only its
members can see. The laps themselves still count for the public top 10. Every member can share the invite
link, and deleting the group is the only way to stop a link working.

The rules are in `migrations/20261219160000_add_groups.sql`: the browser can't reach the group tables, only
functions that check who is asking.

### Racing friends

Signed-in players can open **Race friends** to race up to three cars live. One opens a race and sends the
link or code, then picks the map and starts. Laps driven in a race count for the leaderboard as usual.

Amplify can't hold connections open, so the browsers connect straight to each other with WebRTC, and the
cars' positions never reach the server. The database only holds who is in a race and passes on the messages
that set up each connection (`lib/race.ts` and `migrations/20261219200000_add_races.sql`).

- Players in a race can see each other's IP address. The game tells them before they join.
- To find its own public address, each browser asks a STUN server, Cloudflare's free one.
- Some company and mobile networks block direct connections. Players there see "Can't connect" unless a
  TURN server is set up to relay their traffic. `/api/ice` gives each signed-in player TURN credentials that
  expire, so no lasting password reaches the browser. Set one of these as environment variables on the
  Amplify app (they're read when the route runs, so no rebuild of the page is needed beyond a deploy):
  - Amazon Kinesis Video Streams' managed TURN: create a signaling channel, then set
    `TURN_KVS_CHANNEL_ARN` to its ARN. Amplify's scoped permissions don't cover Kinesis Video Streams, so
    also set `TURN_KVS_ACCESS_KEY_ID` and `TURN_KVS_SECRET_ACCESS_KEY` (as secrets) for an IAM user allowed
    only `kinesisvideo:GetSignalingChannelEndpoint` and `kinesisvideo:GetIceServerConfig` on that channel.
    Its credentials last about five minutes, so the browser asks for new ones often.
  - Your own [coturn](https://github.com/coturn/coturn), run with `use-auth-secret` and
    `static-auth-secret`: set `TURN_SECRET` to that secret and `TURN_URLS` to its addresses, for example
    `turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp,turns:turn.example.com:443?transport=tcp`.
  - Any other server: `RACE_ICE_SERVERS`, a JSON list of `RTCIceServer`s, added as it is.
- Each browser decides where its own car is, so a cheater could fake a result. Race people you trust.

To try it with `npm run dev`, put two windows side by side: browsers pause a window that is covered.

To remove a player, with their lap times and the groups they own:

```bash
aws amplifygen3 backend user delete --env preview --email friend@example.com
```

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
#   a m p - r a c e r  
 