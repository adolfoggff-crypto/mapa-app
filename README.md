# Mi patrimonio

Panel para ver **todo tu patrimonio de inversiones en un solo sitio**, sumado en euros y con
precios en directo, aunque lo tengas repartido entre Revolut, MyInvestor, CaixaBank u otras apps.

- Valor total, variación de hoy y rentabilidad sobre lo invertido.
- Reparto por plataforma y por tipo de activo (acciones, ETFs, fondos, cripto, efectivo…).
- Evolución del total en el tiempo (se guarda una foto diaria al abrir la app).
- Precios actualizados cada minuto y convertidos a EUR (USD, GBP… se convierten solos).
- Busca activos por nombre, ticker o **ISIN** (ideal para los fondos de MyInvestor).
- Saldos manuales para cuentas, depósitos o cualquier cosa que no cotice.
- Botón para ocultar importes, modo oscuro, y se puede instalar en el móvil como app.

## Cómo meter cada app

Revolut, MyInvestor y CaixaBank no ofrecen una API pública para particulares, así que la app
no puede leer tus cuentas. Metes **una vez** qué tienes y cuánto, y los precios se actualizan solos.
Solo tendrás que tocarlo cuando compres o vendas.

| App | Qué añadir |
|---|---|
| **Revolut** | Acciones por ticker (`AAPL`, `TSLA`), ETFs, cripto como `BTC-EUR` / `ETH-EUR`. Cuentas remuneradas → *saldo manual*. |
| **MyInvestor** | Fondos indexados buscando su ISIN (p. ej. `IE00B03HD191`) y tus participaciones. |
| **CaixaBank** | Cuentas y depósitos → *saldo manual*. Fondos/planes por ISIN, o *valor manual* si no aparecen. |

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

## Tenerlo en el móvil

Para verlo desde cualquier sitio, súbelo a un hosting de Node gratuito, por ejemplo
[Render](https://render.com): *New → Web Service*, conecta este repositorio, comando de
arranque `npm start`. Luego abre la URL en el móvil y "Añadir a pantalla de inicio".

## Estructura

- `server.js` — servidor sin dependencias: sirve la web y hace de puente con Yahoo Finance.
- `lib/yahoo.js` — cotizaciones, búsqueda y conversión a EUR (con caché de 30 s).
- `public/` — la web (HTML, CSS y JavaScript sin frameworks).
