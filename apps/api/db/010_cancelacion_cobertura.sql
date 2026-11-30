-- Cancelación de cobertura: tracking de cuándo pidió la baja y hasta cuándo
-- tiene cobertura paga.
--
-- Hoy la "cancelación" del portal es un mock: setea ordenes=[] en la sesión
-- del cliente y nada viaja a la DB ni a MP. Para implementar el flujo real
-- (pedir baja → MP cancela → pero la cobertura corre hasta `cobertura_hasta`)
-- necesitamos persistir dos fechas.
--
-- `cancel_requested_at`: cuando el user clickea "cancelar" en el portal
-- (o un admin lo hace desde la ficha). Nullable: solo se setea una vez; si
-- se re-contrata, se vuelve a nulear.
--
-- `cobertura_hasta`: hasta qué día tiene acceso. Se calcula al cancelar
-- tomando `next_payment_date` de la preapproval MP (= fecha del próximo
-- cobro que no va a pasar, pero cubre hasta ese día porque pagó por
-- adelantado). Si no se cancela, esta fecha se mantiene actualizada al
-- último cobro + 1 mes (lo veremos en webhooks).

alter table v3.leads
  add column if not exists cancel_requested_at timestamptz,
  add column if not exists cobertura_hasta     date;

create index if not exists leads_cancel_requested_idx
  on v3.leads (cancel_requested_at)
  where cancel_requested_at is not null;

create index if not exists leads_cobertura_hasta_idx
  on v3.leads (cobertura_hasta)
  where cobertura_hasta is not null;
