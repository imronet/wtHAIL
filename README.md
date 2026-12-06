# 🎧 wtHIAL — *What The Hell Am I Listening*

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x%20Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white)](https://discord.js.org/)

**wtHIAL** es un bot de Discord Open-Source escrito en **Node.js + TypeScript** que monitorea en tiempo real lo que estás escuchando en **Spotify** y publica automáticamente en un canal de Discord una polémica, controversia o escándalo reciente o histórico del artista que suena — aplicando filtros inteligentes anti-spam para no saturar tu servidor.

Además, incluye el comando manual **`/funa <artista>`** para investigar a cualquier artista bajo demanda.

---

## ✨ Características Principales

- **Monitoreo en tiempo real (Spotify Now Playing):** Polling configurable (`POLL_INTERVAL_MS`, por defecto 15s) con renovación automática de `access_token`, manejo de `204 No Content`, pausas y respeto estricto del header `Retry-After` ante respuestas `429`.
- **Filtros Inteligentes Anti-Spam (`FunaOrchestrator`):**
  - **Deduplicación de canción:** Si sigue sonando el mismo `track.id`, no se vuelve a procesar.
  - **Filtro de artista consecutivo:** Si el artista principal ya fue procesado en el turno inmediatamente anterior, busca automáticamente en los artistas secundarios/colaboradores (`feat.`).
  - **Ventana de enfriamiento de 60 minutos:** Evita repetir un mismo artista si volvió a sonar dentro de la última hora.
  - **Deduplicación de URLs:** Persiste las noticias ya publicadas por artista para no repetir exactamente el mismo artículo horas después.
- **Motor de Búsqueda Resiliente con Fallback Automático (`SearchEngine`):**
  - **Primario:** **Brave Search API**.
  - **Secundario (Fallback):** Si Brave devuelve `429`, `403`, `402` o falla, conmuta automáticamente a **Google Custom Search JSON API** sin interrumpir el servicio. (Si solo configuras uno de los dos en `.env`, el bot arranca usando el proveedor disponible).
  - **Filtrado anti-ruido:** Descarta letras de canciones (`genius.com`, `azlyrics.com`, `letras.com`, etc.), tiendas y perfiles genéricos de streaming para priorizar noticias y artículos relevantes.
- **Comando Slash `/funa <artista>`:** Consulta manual con cooldown ligero de 10 segundos por usuario.
- **Estado Persistente Ligero:** Almacenamiento atómico en JSON (`./data/state.json`) que sobrevive a reinicios sin dependencias pesadas.

---

## 🏗️ Arquitectura del Proyecto

```text
wtHIAL/
├── src/
│   ├── config/
│   │   └── env.ts                  # Validación y carga tipada de variables de entorno
│   ├── core/
│   │   ├── SearchEngine.ts         # Queries inteligentes + Brave -> Google CSE fallback + filtro
│   │   ├── StateStore.ts           # Persistencia JSON atómica, cooldowns y URLs publicadas
│   │   └── FunaOrchestrator.ts     # Reglas de negocio (automático + manual)
│   ├── integrations/
│   │   ├── SpotifyPoller.ts        # OAuth2 refresh + polling currently-playing
│   │   └── DiscordBot.ts           # Slash command /funa + publicación de Embeds
│   ├── scripts/
│   │   └── spotify-auth.ts         # CLI interactiva para obtener SPOTIFY_REFRESH_TOKEN
│   ├── types/
│   │   └── index.ts                # Tipos estrictos del dominio
│   ├── utils/
│   │   └── logger.ts               # Logger estructurado por contexto y nivel
│   └── index.ts                    # Punto de entrada y graceful shutdown
├── .env.example
├── Dockerfile
├── docker-compose.yml
├── package.json
├── tsconfig.json
└── LICENSE
```

---

## 🚀 Guía de Configuración Paso a Paso

### 1. Clonar e Instalar

```bash
git clone https://github.com/tu-usuario/wtHIAL.git
cd wtHIAL
npm install
cp .env.example .env
```

---

### 2. Configurar el Bot de Discord

1. Ve al [Discord Developer Portal](https://discord.com/developers/applications) y crea una nueva aplicación (**New Application**).
2. En **General Information**, copia el **Application ID** → `DISCORD_CLIENT_ID`.
3. En **Bot**, haz clic en **Reset Token** y copia el token → `DISCORD_TOKEN`.
4. En **OAuth2 → URL Generator**:
   - Scopes: `bot`, `applications.commands`
   - Bot Permissions: `Send Messages`, `Embed Links`, `View Channel`
5. Abre la URL generada e invita el bot a tu servidor.
6. Activa el **Modo Desarrollador** en Discord, haz clic derecho en el canal donde quieras las publicaciones automáticas y copia su ID → `DISCORD_CHANNEL_ID`.
   - *(Opcional)* Copia también el ID del servidor en `DISCORD_GUILD_ID` para que el comando `/funa` se registre al instante.

---

### 3. Obtener el `SPOTIFY_REFRESH_TOKEN`

1. Ve al [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) y crea una App.
2. En **Settings**, agrega exactamente esta Redirect URI:
   ```text
   http://127.0.0.1:8888/callback
   ```
3. Copia tu **Client ID** (`SPOTIFY_CLIENT_ID`) y **Client Secret** (`SPOTIFY_CLIENT_SECRET`) en tu archivo `.env`.
4. Ejecuta el asistente incluido:
   ```bash
   npm run spotify:auth
   ```
5. Abre el enlace que aparece en consola, autoriza la app en tu navegador y copia el `SPOTIFY_REFRESH_TOKEN` impreso en tu terminal dentro de `.env`.

---

### 4. Configurar Motores de Búsqueda (Brave Search + Google CSE)

> **Nota:** Basta con configurar al menos uno de los dos proveedores para arrancar el bot, aunque se recomienda configurar ambos para tener fallback automático.

#### Primario: Brave Search API
1. Crea una cuenta en [api.search.brave.com](https://api.search.brave.com/) y suscríbete al plan gratuito (Data for Search).
2. Genera una API Key y colócala en `BRAVE_SEARCH_API_KEY`.

#### Secundario (Fallback): Google Custom Search JSON API
Cuando Brave alcanza su límite o devuelve `429`, `403`, `402` o falla, **wtHIAL** conmuta automáticamente a Google CSE:
1. Crea un Programmable Search Engine en [programmablesearchengine.google.com](https://programmablesearchengine.google.com/):
   - Activa **Search the entire web**.
   - Copia el **Search engine ID** → `GOOGLE_CSE_ID`.
2. Habilita la **Custom Search API** en [Google Cloud Console](https://console.cloud.google.com/) y genera una API Key → `GOOGLE_API_KEY`.

---

## ▶️ Ejecución y Despliegue

### Desarrollo Local
```bash
npm run dev
```

### Producción con Node.js / PM2
```bash
npm run build
npm start

# O usando PM2:
npm run build
pm2 start dist/index.js --name wthial
pm2 save
```

### Despliegue con Docker
```bash
docker compose up -d --build
```
El estado persistente (`state.json`) se guarda en el volumen `./data:/app/data`.

---

## 🧪 Scripts Disponibles

| Script | Descripción |
| :--- | :--- |
| `npm run dev` | Inicia el bot en modo desarrollo con recarga automática (`tsx watch`). |
| `npm run build` | Compila TypeScript estricto a `dist/`. |
| `npm start` | Ejecuta la build compilada de producción. |
| `npm run typecheck` | Verifica tipos sin emitir archivos. |
| `npm run spotify:auth` | Asistente CLI para generar el `SPOTIFY_REFRESH_TOKEN`. |
| `npm test` | Ejecuta las pruebas unitarias del núcleo (`node --test`). |

---

## 📄 Licencia

Distribuido bajo la licencia **MIT**. Consulta [LICENSE](./LICENSE) para más información.
