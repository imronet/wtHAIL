# 🎧 wtHAIL — *What The Hell Am I Listening To?*

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x%20Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white)](https://discord.js.org/)

**wtHAIL** es un bot comunitario de Discord Open-Source escrito en **Node.js + TypeScript** que monitorea en tiempo real lo que los usuarios del servidor están escuchando en **Spotify** (vía **Discord Presence**, sin necesidad de OAuth ni tokens de Spotify) y publica automáticamente en un canal una polémica, controversia o postura pública del artista — filtrando falsos positivos con **Google Gemini** y aplicando reglas anti-spam por usuario.

Además, incluye comandos Slash para unirse (`/unirse`), pausar (`/mute` / `/unmute`), cambiar de enfoque (`/modo`), salir (`/salir`) e investigar artistas bajo demanda (`/funa <artista>`).

---

## ✨ Características Principales

- **Bot Comunitario Multi-Usuario (Discord Presence):**
  - Cualquier miembro puede hacer `/unirse` para activar su tracking automático sin compartir tokens ni contraseñas.
  - Estado, historial de canciones y cooldown de 60 minutos **independientes por usuario** (`data/users.json`).
  - Mención directa al usuario (`🎧 @usuario está escuchando...`) en cada publicación automática.
- **Análisis de Relevancia con Gemini AI (`DramaAnalyzer`):**
  - Evalúa los top 5 resultados de búsqueda con `gemini-3.5-flash-lite` en modo JSON estricto para descartar homónimos, falsos positivos y limpiar HTML crudo.
  - Si un artista está limpio o sin postura verificable, publica un embed verde indicando que está *clean* (tanto en `/funa` como en *Now Playing*).
  - Incluye fallback local limpio si `GEMINI_API_KEY` no está configurada.
- **Modos Configurables por Usuario (`/modo`):**
  - `normal`: Polémicas, controversias y escándalos generales.
  - `israel`: Postura pública verificable sobre Israel / Palestina / boicot (BDS).
- **Motor de Búsqueda Resiliente (`SearchEngine`):**
  - **Primario:** **Brave Search API**.
  - **Secundario (Fallback):** Si Brave devuelve `429`, `403`, `402` o falla, conmuta automáticamente a **Google Custom Search JSON API**.
  - Filtra dominios de letras (`genius.com`, `azlyrics.com`, etc.), tiendas y perfiles genéricos de streaming.

---

## 🏗️ Arquitectura del Proyecto

```text
wtHAIL/
├── src/
│   ├── config/
│   │   └── env.ts                  # Validación y carga tipada de variables de entorno
│   ├── core/
│   │   ├── DramaAnalyzer.ts        # Análisis de relevancia y resumen en lenguaje natural (Gemini)
│   │   ├── SearchEngine.ts         # Queries por modo + Brave -> Google CSE fallback + filtro
│   │   ├── StateStore.ts           # Persistencia JSON de URLs publicadas
│   │   └── FunaOrchestrator.ts     # Reglas de negocio (multi-usuario + manual)
│   ├── integrations/
│   │   ├── PresenceWatcher.ts      # Listener de Discord presenceUpdate para Spotify
│   │   └── DiscordBot.ts           # Slash commands (/unirse, /mute, /modo, /funa, etc.)
│   ├── users/
│   │   └── UserRegistry.ts         # Persistencia JSON por usuario (modo, mute, cooldowns)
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
git clone https://github.com/tu-usuario/wtHAIL.git
cd wtHAIL
npm install
cp .env.example .env
```

---

### 2. Configurar el Bot de Discord

1. Ve al [Discord Developer Portal](https://discord.com/developers/applications) y crea una nueva aplicación (**New Application**).
2. En **General Information**, copia el **Application ID** → `DISCORD_CLIENT_ID`.
3. En **Bot**, haz clic en **Reset Token** y copia el token → `DISCORD_TOKEN`.
   - ⚠️ **Importante:** En la sección **Privileged Gateway Intents**, activa **Presence Intent** y **Server Members Intent** para que el bot pueda leer el estado de Spotify de los usuarios.
4. En **OAuth2 → URL Generator**:
   - Scopes: `bot`, `applications.commands`
   - Bot Permissions: `Send Messages`, `Embed Links`, `View Channel`
5. Abre la URL generada e invita el bot a tu servidor.
6. Activa el **Modo Desarrollador** en Discord, haz clic derecho en el canal donde quieras las publicaciones automáticas y copia su ID → `DISCORD_CHANNEL_ID`.
   - *(Opcional)* Copia también el ID del servidor en `DISCORD_GUILD_ID` para que los comandos Slash se registren al instante.

---

### 3. Configurar Motores de Búsqueda (Brave Search + Google CSE)

> **Nota:** Basta con configurar al menos uno de los dos proveedores para arrancar el bot, aunque se recomienda configurar ambos para tener fallback automático.

#### Primario: Brave Search API
1. Crea una cuenta en [api.search.brave.com](https://api.search.brave.com/) y suscríbete al plan gratuito (Data for Search).
2. Genera una API Key y colócala en `BRAVE_SEARCH_API_KEY`.

#### Secundario (Fallback): Google Custom Search JSON API
Cuando Brave alcanza su límite o devuelve `429`, `403`, `402` o falla, **wtHAIL** conmuta automáticamente a Google CSE:
1. Crea un Programmable Search Engine en [programmablesearchengine.google.com](https://programmablesearchengine.google.com/):
   - Activa **Search the entire web**.
   - Copia el **Search engine ID** → `GOOGLE_CSE_ID`.
2. Habilita la **Custom Search API** en [Google Cloud Console](https://console.cloud.google.com/) y genera una API Key → `GOOGLE_API_KEY`.

---

### 4. Configurar Google Gemini API (Recomendado)

1. Genera una API Key gratuita en [Google AI Studio](https://aistudio.google.com/).
2. Colócala en `GEMINI_API_KEY` (por defecto usa `gemini-3.5-flash-lite`).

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
pm2 start dist/index.js --name wthail
pm2 save
```

### Despliegue con Docker
```bash
docker compose up -d --build
```
El estado persistente (`state.json` y `users.json`) se guarda en el volumen `./data:/app/data`.

---

## 🧪 Scripts Disponibles

| Script | Descripción |
| :--- | :--- |
| `npm run dev` | Inicia el bot en modo desarrollo con recarga automática (`tsx watch`). |
| `npm run build` | Compila TypeScript estricto a `dist/`. |
| `npm start` | Ejecuta la build compilada de producción. |
| `npm run typecheck` | Verifica tipos sin emitir archivos. |
| `npm test` | Ejecuta las pruebas unitarias del núcleo (`node --test`). |

---

## 📄 Licencia

Distribuido bajo la licencia **MIT**. Consulta [LICENSE](./LICENSE) para más información.
