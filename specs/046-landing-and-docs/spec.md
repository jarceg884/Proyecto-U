# Spec 046 — Landing pública y documentación en la Admin Console

| Campo | Valor |
|---|---|
| **Padre** | specs/009 (Admin Console, login enterprise) · specs/026 (auto-registro de organizaciones) · specs/045 (marketplace de perfiles) · `docs/ui-standard.md` |
| **Alcance** | (1) `/` deja de redirigir a `/overview` y pasa a ser la **landing pública** de Trust Agent, con acceso al login. (2) Sección **`/docs`** con la documentación de producto (administradores, empleados y plataforma). Solo la consola: sin cambios en el API, el edge (`console/src/lib/edge-routes.ts`), el login ni el shell autenticado. |
| **Fuente** | Pedido del usuario (25-nov-2026): *"Le puedes crear una Landing Page a la App de forma profesional? Digamos que sea la página default y que desde ahí pueda ir a hacer login. Y con un apartado de docs a la del trust agent"*. |
| **Reglas** | Nada simulado: aceptación con navegador real sobre la consola desplegada. El contenido describe solo lo que el producto hace hoy (cada afirmación verificada contra el código o una prueba en vivo). Mismo design system de la consola. |

## Decisiones

| ID | Decisión |
|---|---|
| D-046-01 | La landing es una superficie *Decide/Learn*: hero con CTA principal **Sign in** (o **Open console** si hay sesión), un ejemplo de política firmada como imagen de producto, cómo fluye el control (proveedor → organización → equipo), qué gobierna el admin, por qué se cumple (seguridad) y cómo empezar según el perfil (admin, organización nueva, empleado). |
| D-046-02 | **Bilingüe EN/ES.** `docs/ui-standard.md` fija el copy de UI en inglés y la spec 045 pidió español en la UI: la landing y los docs se sirven en ambos. Idioma = cookie `ta_site_lang` → `Accept-Language` → inglés. Selector en el header; la elección se recuerda un año. El resto de la consola no cambia. |
| D-046-03 | Mismo design system: tokens de `globals.css`, Geist, `components/ui.tsx`, lucide-react con stroke 1.75 y animaciones `ta-*` bajo `prefers-reduced-motion`. `LinkButton` (enlace con las variantes de `Button`) y el tamaño `lg` (44 px, objetivo táctil) viven en `ui.tsx`. |
| D-046-04 | **Sin enlace de descarga genérico**: el enlace de la app lo envía el administrador de cada organización (decisión de producto). La landing y los docs lo explican; la descarga sigue en `/download/<org>`. |
| D-046-05 | Con la cookie de sesión de la consola, la landing y los docs muestran **Open console** (→ `/overview`); el shell autenticado sigue validando la sesión y manda a `/login` si expiró. Ningún flujo redirige a `/` después del login (verificado). |
| D-046-06 | Docs dentro de la app, públicas, en 8 páginas: Introducción, Primeros pasos, App de escritorio, Políticas, Modelos y presupuestos, Seguridad, Autoalojamiento y Preguntas frecuentes. Los nombres de la UI de la consola se citan como aparecen en ella (en inglés). |
| D-046-07 | El pie lleva el aviso de licencia: MIT, «tal cual», sin garantía (coherente con `LICENSE` y el README). |
| D-046-08 | El favicon de Trust Agent (`public/trust-agent-mark.svg`) se declara **solo** en las páginas públicas (landing, docs, login, alta) vía `lib/public-metadata.ts`. El shell autenticado no declara favicon: aplica el de cada organización en runtime (spec 028), así que la marca blanca no cambia. |

## Criterios de aceptación (journey)

1. Sin sesión, abrir la consola en `/` muestra la landing; **Sign in** lleva a `/login` y el login sigue funcionando.
2. **Docs** abre `/docs`; la barra lateral (y el menú en móvil) llega a las 8 páginas; anterior/siguiente funciona; cada página muestra su contenido.
3. El selector cambia entre inglés y español en la landing y en los docs, y la elección se mantiene al navegar y al recargar.
4. Con cookie de sesión, el header muestra **Open console** y lleva a `/overview`.
5. Las rutas del edge no cambian: `npm run test:edge` en verde.
6. A 1440 px y a 390 px no hay desbordes y el navegador no registra errores.
7. `npm run lint` y `npm run build` limpios; desplegada en el piloto y verificada por la IP pública.
