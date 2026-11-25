# Bizaffix AI Growth Platform: shuru kaise karein

## Folder mein kya hai

```
bizaffix-growth/
├── apps/
│   ├── api/          Backend (NestJS): database, AI agents, Google integrations
│   └── web/          Frontend (Next.js): dashboard jo browser mein khulta hai
├── packages/
│   └── shared/       Dono apps ki common settings (pipeline stages, services)
├── docs/screenshots/ App ke screenshots
├── .env.example      Saari settings ki list (keys yahan se copy karein)
├── docker-compose.yml       Local database + Redis
├── docker-compose.prod.yml  Production (Coolify) deployment
├── README.md         Technical documentation (English)
└── START-HERE.md     Ye file
```

## Computer pe pehle ye install karein

1. **Node.js 22**: https://nodejs.org
2. **Docker Desktop**: https://www.docker.com/products/docker-desktop (install karke open rakhein)
3. **pnpm**: terminal mein chalayein: `npm install -g pnpm`

## Chalane ke steps

Terminal mein is folder ke andar ye commands ek ek karke chalayein:

```bash
pnpm install
```

```bash
docker compose up -d
```

```bash
cp .env.example apps/api/.env
```

```bash
echo "NEXT_PUBLIC_API_URL=http://localhost:4000/api" > apps/web/.env.local
```

Ab `apps/api/.env` ko editor mein kholein aur ye 3 cheezein bharein:

| Setting | Kya daalna hai |
|---|---|
| `JWT_SECRET` | random secret. Ye command chala ke jo aaye wo paste karein: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `ENCRYPTION_KEY` | upar wali command **dobara** chala ke nayi value paste karein |
| `ANTHROPIC_API_KEY` | apni Claude API key (console.anthropic.com → API Keys) |

Phir:

```bash
pnpm db:migrate
```

```bash
pnpm dev
```

Browser mein **http://localhost:3000** kholein, **Create one** pe click karke account banayein (aap Admin ban jayenge).

## Google keys (optional)

Inke bina bhi app chalegi. Ye features inse chalu hote hain:

| Setting | Feature |
|---|---|
| `PAGESPEED_API_KEY` | Website audit mein performance score |
| `GOOGLE_PLACES_API_KEY` | Lead Generation (Google Maps search) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` | Visitor Analytics (GA4 + Search Console) |

Har key kaise banti hai, iski detail `.env.example` aur `README.md` mein hai.

## Masla aaye to

- **"port already in use"**: koi aur app 3000 ya 4000 port pe chal rahi hai. Use band karein.
- **Database connect nahi ho raha**: Docker Desktop khula hai? `docker compose up -d` dobara chalayein.
- **`.env` badli lekin asar nahi hua**: `pnpm dev` ko Ctrl+C se band karke dobara chalayein.

Keys kabhi chat ya email mein share na karein. Ye sirf `.env` file mein rahein.
