/**
 * Metadatos compartidos de las páginas públicas (spec 046): el favicon de
 * Trust Agent va SOLO en landing, docs, login y alta. El shell autenticado no
 * lo declara: aplica el favicon de cada organización en runtime (spec 028).
 */
import type { Metadata } from "next";

export const PUBLIC_ICONS: Metadata["icons"] = {
  icon: [{ url: "/trust-agent-mark.svg", type: "image/svg+xml" }],
};
