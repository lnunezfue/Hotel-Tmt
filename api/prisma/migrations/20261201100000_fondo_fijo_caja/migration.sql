-- Fondo fijo de apertura por caja (pedido de gerencia 1/12): recepción abre con este monto,
-- no lo escribe; solo administración (config.empresa) lo cambia.
ALTER TABLE caja ADD COLUMN fondo_fijo DECIMAL(10,2) NOT NULL DEFAULT 100.00 AFTER nombre;
