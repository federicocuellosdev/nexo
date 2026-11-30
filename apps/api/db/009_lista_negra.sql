-- Validación pre-pago: edad [18, 55] + nacionalidad argentina.
--
-- Gate nuevo entre "entrar al portal" y "generar la suscripción": al clickear
-- Pagar, el frontend pregunta fecha_nacimiento + es_argentino. El backend
-- valida y marca `bloqueado=true` + inserta en `lista_negra` si no cumple.
--
-- `lista_negra` es append-only para auditoría (cada vez que alguien queda
-- bloqueado queda una fila con el motivo y el detalle). `leads.bloqueado` es
-- la flag que el runtime consulta para gatillar la UI grisada + rechazar
-- cualquier intento de POST /subscriptions para ese lead.
--
-- `es_argentino` vive en leads (no en lista_negra) porque lo guardamos
-- SIEMPRE, no solo para los bloqueados. Hoy solo se usa para la validación,
-- pero mañana puede servir para SF o reporting.

alter table v3.leads
  add column if not exists es_argentino     boolean,
  add column if not exists bloqueado        boolean not null default false,
  add column if not exists bloqueado_at     timestamptz,
  add column if not exists motivo_bloqueo   text;

create index if not exists leads_bloqueado_idx on v3.leads (bloqueado) where bloqueado = true;

create table if not exists v3.lista_negra (
  id             uuid primary key default gen_random_uuid(),
  lead_id        uuid references v3.leads(id) on delete set null,
  -- Motivo compuesto: 'edad' | 'nacionalidad' | 'ambos'
  motivo         text not null check (motivo in ('edad', 'nacionalidad', 'ambos')),
  edad           int,
  es_argentino   boolean,
  fecha_nacimiento date,
  email          text,
  dni            text,
  created_at     timestamptz not null default now()
);

create index if not exists lista_negra_lead_idx on v3.lista_negra (lead_id);
create index if not exists lista_negra_email_idx on v3.lista_negra (lower(email));
create index if not exists lista_negra_dni_idx on v3.lista_negra (dni);
