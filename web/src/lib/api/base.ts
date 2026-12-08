/**
 * Dónde está la API. Por defecto en el mismo servidor que la interfaz (/api). Si la interfaz se publica en otro
 * servidor (cPanel) y la API en el VPS, se construye con VITE_API_URL=https://api-hotel.midominio.com.
 */
export const API_BASE = `${(import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '')}/api`;
