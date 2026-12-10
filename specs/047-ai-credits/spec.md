# Spec 047 — AI Credits: la moneda que ven las organizaciones

| Campo | Valor |
|---|---|
| **Padre** | specs/005 (presupuestos y gasto) · specs/009 (Admin Console) · specs/025 (Provider Console) · specs/035 (uso por usuario) · specs/046 (landing y docs) |
| **Alcance** | Las organizaciones (administradores, empleados, la app de escritorio y el agente) ven y fijan su consumo **solo en AI Credits**. El proveedor del SaaS ve dólares y créditos con su equivalencia. La contabilidad y el corte siguen en USD. |
| **Fuente** | Pedido del usuario (26-nov-2026): *«de cara al cliente u organización quiero implementar la economía de IA Credits… por ejemplo $20 = 1000 AI Credits. La organización o los clientes finales jamás deben ver su consumo en dólares pero sí en créditos, y el proveedor SaaS puede ver las equivalencias sin problemas.»* |
| **Reglas** | Nada simulado: aceptación sobre la consola desplegada y la app instalada. El límite se aplica en el servidor (no basta con ocultar en la UI). |

## Modelo

- **Tasa de la plataforma:** `TRUST_AI_CREDITS_PER_USD` (por defecto **50** → **1,000 AI Credits = $20.00**; 1 crédito = $0.02). Es una sola tasa para toda la plataforma y la define el operador del proveedor.
- **Precio por cliente:** sigue siendo el margen existente por organización (`maas_margin_bps`, modo central). Los créditos se calculan sobre el **costo facturado** (base × margen; BYOK sin margen): `créditos = USD facturado × tasa`.
- **Unidad contable:** USD (centavos) en el ledger, los presupuestos, los contadores y los límites de las claves de LiteLLM. Los créditos son una vista determinista; el corte de presupuesto no cambia.

## Decisiones

| ID | Decisión |
|---|---|
| D-047-01 | Unidad «AI Credits». Tasa global `TRUST_AI_CREDITS_PER_USD` (> 0, por defecto 50). El precio por cliente se maneja con el margen existente, no con la tasa. |
| D-047-02 | USD sigue siendo la unidad contable y de enforcement. No se migran datos: los créditos se derivan del USD facturado con la tasa vigente. |
| D-047-03 | **Límite en el servidor:** toda respuesta JSON del API a un principal de organización (sesión de admin, token de usuario o de dispositivo) pasa por la vista de créditos (middleware): `*_cents` → `*_credits`; `*_usd` → `*_credits` (o se elimina si ya existe la versión en centavos); el costo base del proveedor (`cost_base_*`) y el margen se eliminan. Las rutas del proveedor no se tocan. |
| D-047-04 | Las organizaciones fijan montos en créditos: `amount_credits` (presupuestos) e `initial_budget_credits` (departamentos), en créditos enteros ≥ 0. El API ya no acepta USD de una organización. |
| D-047-05 | Exportaciones (CSV de uso y de auditoría) en créditos. La auditoría se convierte al leerla: la cadena de hashes guardada no cambia. |
| D-047-06 | Los mensajes a la organización (aviso de activación) hablan en créditos. |
| D-047-07 | Precios del catálogo para la organización: créditos por millón de tokens **con su margen** (central) o al costo (BYOK), para que coincidan con lo que se le descuenta. |
| D-047-08 | El paquete de gobernanza firmado lleva `budget.<nivel>.remaining_credits` y ya no lleva centavos. App de escritorio **0.7.7**: Configuración → Gobernanza y el contexto del agente en créditos, y en modo gobernado se ocultan los costos en USD propios de Hermes (costo de sesión, precios del selector de modelos). Una 0.7.6 sin actualizar muestra «No limit set» hasta actualizarse; el corte no se afecta (lo aplica el gateway). |
| D-047-09 | Provider Console: el proveedor ve **todo monto en las dos unidades**, USD (lo facturado) y AI Credits (lo que ve la organización), con un solo componente (`DualAmount`): lista de tenants, resumen de consumo del periodo y presupuestos asignados, detalle del tenant (presupuesto mensual, consumido, disponible o excedido), activación y aprovisionamiento (vista previa en créditos del presupuesto en USD) y precios de Model Providers (¢/M con su equivalente en créditos/M antes del margen). Tarjeta con la tasa y equivalencias. La tasa se ve pero no se edita desde la UI: cambiarla re-expresa todas las cifras de todas las organizaciones, así que es una acción deliberada del operador (variable de entorno y reinicio, documentada). |
| D-047-10 | El relay `/llm` del edge reenvía solo una lista cerrada de cabeceras de respuesta (`RESPONSE_HEADERS` en `edge-routes.ts`), así que las de costo y gasto de LiteLLM (`x-litellm-response-cost`, `x-litellm-key-spend`, …) nunca llegan al equipo. Una prueba de `edge-routes.test.mjs` falla si alguien agrega a la lista una cabecera de costo, gasto o presupuesto. |
| D-047-11 | Redondeo: presupuestos en créditos enteros; gasto y saldo con hasta 4 decimales en el API (la UI muestra 2, o 4 para montos < 1). Las suites heredadas corren con tasa 100 (crédito = centavo) para comprobar que la lógica de presupuestos no cambió; las pruebas de esta spec usan la tasa real de 50. |
| D-047-12 | Landing y docs públicos hablan de AI Credits y no publican la tasa en dólares (es información comercial del proveedor). La guía de self-hosting nombra la variable y remite a `.env.example` para el valor por defecto. |
| D-047-13 | Precios BYOK declarados por la organización (metadata de la conexión `llm`): entran como `input_price_credits_per_m` / `output_price_credits_per_m` y se guardan en centavos por millón con 4 decimales. Discovery, el catálogo y el mapa de costos del gateway siguen en una sola unidad, y al leer la conexión el middleware los devuelve en créditos. `*_price_cents_per_m` de una organización responde 422. Los precios de los proveedores de modelos de la plataforma (`/api/admin/model-providers`) siguen en centavos: son del proveedor. |
| D-047-14 | Texto libre hacia la organización: los mensajes de validación de presupuestos («Department budgets add up to 700,000 AI Credits, 1 AI Credit more…») y el aviso de activación se redactan en créditos. Los avisos guardados antes de esta spec se vuelven a redactar al leerlos a partir del monto guardado. |

## Criterios de aceptación

1. Con sesión de administrador, ninguna respuesta del API de organización contiene `*_cents`, `*_usd`, costo base ni margen; los montos llegan en `*_credits` con la tasa correcta (prueba que recorre los endpoints con dinero, con tasa 50).
2. `PUT /api/budgets/*` acepta `amount_credits` y guarda `amount_credits × 100 / tasa` centavos; `amount_cents` de una organización responde 422. Lo mismo para `initial_budget_credits` y para los precios BYOK (D-047-13).
3. El CSV de uso y la auditoría (UI y exportación) muestran créditos.
4. El proveedor ve en `/api/admin/tenants` dólares y créditos, más la tasa.
5. Admin Console: presupuestos, overview, departamentos, uso, modelos y auditoría solo en créditos; ningún «$» ni «USD» en la UI de la organización (barrido con navegador real).
6. Provider Console: equivalencias visibles en la lista, el detalle y la activación.
7. App 0.7.7 instalada: Configuración → Gobernanza en créditos, el agente responde su saldo en créditos y no aparecen costos en USD.
8. Suites de plataforma, lint y build en verde; desplegado y verificado por la IP pública.
