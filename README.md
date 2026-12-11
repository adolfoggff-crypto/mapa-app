# Mi patrimonio

Panel para ver **todo tu patrimonio de inversiones en un solo sitio**, sumado en euros y con
precios en directo, aunque lo tengas repartido entre Revolut, MyInvestor, CaixaBank, Trade Republic u otras apps.

- Valor total, variación de hoy y rentabilidad sobre lo invertido.
- Reparto por plataforma y por tipo de activo (acciones, ETFs, fondos, cripto, efectivo…).
- Gráfica **Hoy** en tiempo real: el valor de tu cartera a lo largo del día (precios cada 5 min, se actualiza cada minuto) comparado con el cierre de ayer.
- Evolución del total en el tiempo (1M, 3M, 1A, Todo): se guarda una foto diaria al abrir la app.
- Toca cualquier activo para ver su **ficha con gráfica en directo** (Hoy, 5D, 1M, 6M, 1A, 5A) y los números de tu posición.
- **Aportaciones mensuales**: en cada posición puedes poner cuánto aportas al mes, qué día, desde cuándo y hasta cuándo (o sin fecha de fin). La app suma cada aportación sola ese día: en acciones, ETFs y fondos compra las participaciones al precio de ese día; en saldos manuales aumenta el saldo.
- Precios actualizados cada minuto y convertidos a EUR (USD, GBP… se convierten solos).
- Busca activos por nombre, ticker o **ISIN** (ideal para los fondos de MyInvestor).
- Saldos manuales para cuentas, depósitos o cualquier cosa que no cotice.
- Botón para ocultar importes, modo oscuro, y se puede instalar en el móvil como app.

## Cómo meter cada app

Revolut, MyInvestor, CaixaBank y Trade Republic no ofrecen una API pública para particulares, así que la app
no puede leer tus cuentas. Metes **una vez** qué tienes y cuánto, y los precios se actualizan solos.
Solo tendrás que tocarlo cuando compres o vendas.

| App | Qué añadir |
|---|---|
| **Revolut** | Acciones por ticker (`AAPL`, `TSLA`), ETFs, cripto como `BTC-EUR` / `ETH-EUR`. Cuentas remuneradas → *saldo manual*. |
| **MyInvestor** | Fondos indexados buscando su ISIN (p. ej. `IE00B03HD191`) y tus participaciones. |
| **CaixaBank** | Cuentas y depósitos → *saldo manual*. Fondos/planes por ISIN, o *valor manual* si no aparecen. |
| **Trade Republic** | Acciones y ETFs por ISIN (p. ej. `IE00B4L5Y983`), cripto como `BTC-EUR`. Efectivo remunerado → *saldo manual*. |

## Privacidad

Tus posiciones se guardan **solo en tu navegador** (localStorage). El servidor únicamente pide
precios a Yahoo Finance y no guarda nada. Usa *⋮ → Exportar copia* de vez en cuando para tener
respaldo, e *Importar copia* para pasarlo a otro dispositivo.

## Arrancarlo

Necesitas Node.js 18 o superior. No hay dependencias que instalar.

```bash
npm start        # abre http://localhost:3000
npm test         # tests de la API con precios simulados
```

## Tenerlo en el móvil (Render, gratis)

El repo incluye `render.yaml`, así que Render lo configura solo:

1. Entra en [render.com](https://render.com) y regístrate con tu cuenta de GitHub.
2. *New → Blueprint* y elige el repositorio `mapa-app` (y la rama donde esté el código).
3. Pulsa *Apply*. En 1-2 minutos tendrás una URL tipo `https://mi-patrimonio.onrender.com`.
4. Ábrela en el móvil → menú del navegador → *Añadir a pantalla de inicio*.

Cada vez que se suba un cambio a esa rama, Render lo vuelve a publicar solo.
En el plan gratuito el servidor se duerme tras 15 min sin uso: la primera carga puede tardar ~1 min.

## Estructura

- `server.js` — servidor sin dependencias: sirve la web y hace de puente con Yahoo Finance.
- `lib/yahoo.js` — cotizaciones, búsqueda y conversión a EUR (con caché de 30 s).
- `public/` — la web (HTML, CSS y JavaScript sin frameworks).
