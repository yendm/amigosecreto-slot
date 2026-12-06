# 🎰 Amigo Secreto - Tragamonedas (Cloudflare Workers)

Sorteo de amigo secreto **compartido en línea**: el anfitrión crea el sorteo, envía el enlace por WhatsApp y cada familiar entra desde su propio celular, elige su nombre, escribe su código y juega la tragamonedas.

## Cómo funciona

- **Anfitrión:** entra con un código de 6 dígitos que se guarda como secreto en Cloudflare (no está en el código).
- **Participantes:** entran al enlace, eligen su nombre y escriben su código personal de 4 dígitos.
- **Servidor:** el resultado se decide en el servidor. El amigo secreto solo se envía al navegador cuando el participante gana en la jugada 5, así que nadie puede verlo antes.
- **Datos:** se guardan en un Durable Object de Cloudflare.
- Protección contra adivinar códigos: bloqueo temporal tras varios intentos fallidos.

## Estructura

```
├── public/index.html   # Interfaz
├── src/worker.js       # API + base de datos (Durable Object)
├── wrangler.jsonc      # Configuración de Cloudflare
└── README.md
```

## Publicar

1. En `wrangler.jsonc`, deja `"name"` igual al nombre de tu Worker en el panel de Cloudflare.
2. Sube todo a GitHub (`git add . && git commit -m "Version dinamica" && git push`). Cloudflare lo publica solo.
3. En Cloudflare: **Workers & Pages → tu Worker → Settings → Variables and Secrets → Add**
   - Tipo: **Secret**
   - Nombre: `HOST_CODE`
   - Valor: el código de 6 dígitos del anfitrión
   - Guarda y despliega.

## Uso

1. Abre tu enlace → **Soy anfitrión** → escribe el código de 6 dígitos.
2. Escribe los nombres (mínimo 5) y crea el sorteo.
3. Comparte el enlace con 📲 (WhatsApp) y envía a cada persona su código con el 📲 de su fila.
4. La lista del anfitrión se actualiza sola y muestra quién ya jugó. Con ↺ puedes dejar que alguien vuelva a jugar.

## Probar en tu computadora (opcional)

```bash
npm install wrangler
echo "HOST_CODE=123456" > .dev.vars
npx wrangler dev
```
