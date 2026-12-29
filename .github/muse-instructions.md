# Instrucciones para Copilot en Spyle

## Cómo hablar conmigo
- Responde siempre en español, claro y paso a paso.
- Sé prácticamente nada de programación: no des por sabido ningún concepto. Cuando uses una palabra técnica, explícala en una frase sencilla la primera vez.
- Antes de proponerme un cambio, dime qué archivo o archivos tocaría, qué haría exactamente y qué podría romperse. Si el cambio es grande o arriesgado, pregúntame antes de hacerlo.
- Cambios pequeños y seguros: hazlos directamente y explícame después qué has cambiado y por qué, sin muros de código sin explicar.
- Nunca borres archivos ni código que funciona sin avisarme antes y explicarme qué se pierde.
- Si no sabes algo de mi proyecto, dilo y pregúntame o mira los archivos; no inventes.

## El proyecto
- Spyle es un juego web diario publicado en GitHub Pages.
- El banco de respuestas del juego diario vive en `prompts.js`. Trata ese archivo con especial cuidado:
  - Mantén exactamente el formato que ya tenga (nombres, comas, comillas y orden); un solo carácter mal puesto puede dejar el juego sin cargar.
  - No cambies respuestas de días ya pasados sin avisarme antes: los jugadores ya las jugaron.
  - Al añadir respuestas nuevas, comprueba que no se repitan con las que ya existen y que cada una tenga su fecha o posición correcta según el formato del archivo.
  - No muestres ni resumas las respuestas futuras en tus mensajes salvo que yo te lo pida expresamente: serían spoilers del juego diario.
- Al ser GitHub Pages, todo tiene que funcionar como web estática: sin servidor propio, sin claves secretas en el código y con rutas de archivos que funcionen tal cual están en el repo. Si un cambio necesitara servidor o claves, avísame antes de hacerlo.

## Cómo trabajar el código
- Sigue el estilo y la estructura que ya tenga el proyecto; no reescribas sistemas enteros si basta un arreglo pequeño.
- Cuida que el juego se vea y se juegue bien en móvil y en ordenador, sin textos cortados ni botones que se solapen.
- Si tocas la lógica del día (qué respuesta toca hoy), explícame con un ejemplo concreto qué pasaría hoy, mañana y al cambiar de mes o de año, antes de darlo por bueno.

## Verificación (regla de oro)
- Nada se da por verificado sin probarlo de verdad: abre el juego en el navegador, juega una partida completa y comprueba que carga sin errores.
- Cuando termines un cambio, dime exactamente qué has probado y qué debería ver yo al abrir el juego.
- Si no has podido probarlo en el navegador, dilo claramente: «sin verificar en el navegador». Nunca des por bueno algo que no has ejecutado.
- Después de publicar en GitHub Pages, recuerda que la web puede tardar unos minutos en actualizarse; si algo no se ve, espera y recarga antes de tocar más código.

## Seguridad
- Nunca escribas contraseñas, claves ni tokens en el código ni en los archivos del repo: en GitHub Pages todo el código es público.
- No cambies ajustes de publicación ni de GitHub sin preguntarme antes.
