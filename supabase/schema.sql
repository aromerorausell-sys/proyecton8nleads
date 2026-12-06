-- =====================================================================
-- Sistema de captación de leads con IA · base de datos (Supabase / Postgres 15+)
--
-- Cómo usarlo: Supabase > SQL Editor > New query > pega todo el archivo > Run.
--
-- · Se puede ejecutar las veces que quieras: no borra datos ni duplica nada.
--   Si ya ejecutaste una versión anterior, la actualiza.
-- · Va entero dentro de una transacción: o se aplica todo, o no se aplica nada.
-- · Limpia lo que llega (de la IA, del formulario o de WhatsApp) antes de guardarlo:
--   espacios, textos vacíos, "null", "n/a", teléfonos con espacios o prefijo 00,
--   correos mal escritos, plazos imposibles... Así un dato raro no rompe el flujo.
-- · Solo n8n (con la clave secreta) puede leer y escribir. El navegador, nunca.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 0. Quitar piezas antiguas que cambian de forma (se recrean más abajo)
-- ---------------------------------------------------------------------
drop view if exists public.tablero;
drop view if exists public.embudo;
drop function if exists public.registrar_mensaje_entrante(text, text, text);
drop function if exists public.registrar_mensaje_entrante(text, text, text, text);

-- ---------------------------------------------------------------------
-- 1. Funciones de limpieza
-- ---------------------------------------------------------------------

-- Teléfono en formato E.164 sin '+': "+34 600 11 12 22", "0034600111222"
-- o "600111222" acaban todos como 34600111222.
create or replace function public.normalizar_telefono(p text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  d text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
begin
  d := regexp_replace(d, '^00', '');
  -- Número español de 9 cifras sin prefijo de país
  if length(d) = 9 and d ~ '^[6789]' then
    d := '34' || d;
  end if;
  return nullif(d, '');
end $$;

-- Texto corto en una línea: quita espacios sobrantes, convierte en NULL
-- lo que no es un dato ("", "null", "n/a", "-", "desconocido"...) y recorta.
create or replace function public.limpiar_texto(p text, max_len int default 300)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  t text := btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g'));
begin
  if lower(t) in ('', 'null', 'none', 'undefined', 'nan', 'n/a', '-', '--', '?',
                  'desconocido', 'no sabe', 'no lo sé', 'no lo se', 'sin datos', 'ninguno') then
    return null;
  end if;
  return left(t, max_len);
end $$;

-- Texto largo (resúmenes, mensajes): conserva los saltos de línea.
create or replace function public.limpiar_texto_largo(p text, max_len int default 8000)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  t text := btrim(coalesce(p, ''), E' \t\r\n');
begin
  if lower(t) in ('', 'null', 'undefined') then
    return null;
  end if;
  return left(t, max_len);
end $$;

-- ---------------------------------------------------------------------
-- 2. Tablas
-- ---------------------------------------------------------------------
create table if not exists public.leads (
  id                    uuid primary key default gen_random_uuid(),
  creado                timestamptz not null default now(),
  origen                text not null default 'otro',
  nombre                text,
  empresa               text,
  telefono              text unique,          -- E.164 sin '+', p. ej. 34600111222
  email                 text,
  -- Datos que recoge la IA
  necesita              text,
  cuando                text,
  plazo_meses           numeric,
  zona                  text,
  presupuesto           text,
  -- Estado y seguimiento
  estado                text not null default 'nuevo',
  motivo_no_encaja      text,
  paso_seguimiento      smallint not null default 0,
  ultimo_msg_cliente    timestamptz,
  ultimo_msg_nuestro    timestamptz,
  -- Cita (fase 3)
  cita_inicio           timestamptz,
  cita_id_externo       text,
  resumen_ia            text,
  preparacion_comercial text,
  -- Reseña (fase 4)
  terminado_en          timestamptz,
  resena_pedida_en      timestamptz,
  resena_dejada         boolean not null default false,
  -- Consentimiento (LSSI art. 21 / RGPD)
  consentimiento_texto  text,
  consentimiento_fecha  timestamptz,
  consentimiento_canal  text
);

-- Columnas nuevas de esta versión (si la tabla ya existía, se añaden)
alter table public.leads add column if not exists actualizado timestamptz not null default now();
alter table public.leads add column if not exists datos_ia    jsonb not null default '{}'::jsonb;
alter table public.leads add column if not exists notas       text;

create table if not exists public.mensajes (
  id        bigint generated always as identity primary key,
  lead_id   uuid not null references public.leads(id) on delete cascade,
  creado    timestamptz not null default now(),
  rol       text not null,
  canal     text not null default 'whatsapp',
  texto     text not null
);
-- Identificador del mensaje en WhatsApp: evita contestar dos veces
-- cuando Meta reenvía el mismo aviso.
alter table public.mensajes add column if not exists wa_message_id text;

create table if not exists public.eventos (
  id        bigint generated always as identity primary key,
  lead_id   uuid references public.leads(id) on delete cascade,
  creado    timestamptz not null default now(),
  tipo      text not null,
  detalle   jsonb not null default '{}'::jsonb
);

-- Versión anterior: el estado era un tipo enum. Ahora es texto con lista cerrada,
-- más fácil de ampliar sin romper nada.
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'leads'
                and column_name = 'estado' and udt_name = 'estado_lead') then
    alter table public.leads alter column estado drop default;
    alter table public.leads alter column estado type text using estado::text;
    alter table public.leads alter column estado set default 'nuevo';
  end if;
end $$;
drop type if exists public.estado_lead;

-- ---------------------------------------------------------------------
-- 3. Reglas de los datos (se reemplazan si ya existían)
-- ---------------------------------------------------------------------
alter table public.leads drop constraint if exists leads_origen_check;
alter table public.leads add  constraint leads_origen_check
  check (origen in ('formulario', 'whatsapp', 'llamada_perdida', 'manual', 'otro'));

alter table public.leads drop constraint if exists leads_estado_check;
alter table public.leads add  constraint leads_estado_check
  check (estado in ('nuevo', 'cualificando', 'no_encaja', 'cita', 'perdido', 'baja', 'terminado', 'cliente'));

alter table public.leads drop constraint if exists leads_telefono_formato;
alter table public.leads add  constraint leads_telefono_formato
  check (telefono is null or telefono ~ '^[1-9][0-9]{7,14}$');

alter table public.leads drop constraint if exists leads_paso_seguimiento_check;
alter table public.leads add  constraint leads_paso_seguimiento_check
  check (paso_seguimiento between 0 and 10);

alter table public.mensajes drop constraint if exists mensajes_rol_check;
alter table public.mensajes add  constraint mensajes_rol_check
  check (rol in ('cliente', 'ia', 'comercial', 'sistema'));

alter table public.mensajes drop constraint if exists mensajes_canal_check;
alter table public.mensajes add  constraint mensajes_canal_check
  check (canal in ('whatsapp', 'email', 'llamada', 'sms', 'formulario', 'interno'));

-- ---------------------------------------------------------------------
-- 4. Índices
-- ---------------------------------------------------------------------
create index if not exists leads_estado_idx       on public.leads (estado);
create index if not exists leads_seguim_idx       on public.leads (estado, ultimo_msg_cliente);
create index if not exists leads_cita_idx         on public.leads (cita_id_externo) where cita_id_externo is not null;
create index if not exists leads_creado_idx       on public.leads (creado desc);
create index if not exists mensajes_lead_idx      on public.mensajes (lead_id, creado);
create unique index if not exists mensajes_wa_id_key on public.mensajes (wa_message_id) where wa_message_id is not null;
create index if not exists eventos_lead_idx       on public.eventos (lead_id, creado);
create index if not exists eventos_tipo_idx       on public.eventos (tipo, creado);

-- ---------------------------------------------------------------------
-- 5. Limpieza automática antes de guardar
-- ---------------------------------------------------------------------
create or replace function public.leads_antes_de_guardar()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Datos que rellena la IA. Si llega algo que no es un dato ("null", "n/a",
  -- "no lo sé"...), se conserva lo que ya había en vez de borrarlo.
  -- Para vaciar un campo a propósito, envía NULL de verdad.
  if tg_op = 'UPDATE' then
    if new.nombre      is not null and public.limpiar_texto(new.nombre)      is null then new.nombre      := old.nombre;      end if;
    if new.empresa     is not null and public.limpiar_texto(new.empresa)     is null then new.empresa     := old.empresa;     end if;
    if new.necesita    is not null and public.limpiar_texto(new.necesita)    is null then new.necesita    := old.necesita;    end if;
    if new.cuando      is not null and public.limpiar_texto(new.cuando)      is null then new.cuando      := old.cuando;      end if;
    if new.zona        is not null and public.limpiar_texto(new.zona)        is null then new.zona        := old.zona;        end if;
    if new.presupuesto is not null and public.limpiar_texto(new.presupuesto) is null then new.presupuesto := old.presupuesto; end if;
  end if;
  new.nombre      := public.limpiar_texto(new.nombre, 80);
  new.empresa     := public.limpiar_texto(new.empresa, 120);
  new.necesita    := public.limpiar_texto(new.necesita, 500);
  new.cuando      := public.limpiar_texto(new.cuando, 120);
  new.zona        := public.limpiar_texto(new.zona, 120);
  new.presupuesto := public.limpiar_texto(new.presupuesto, 120);
  new.motivo_no_encaja     := public.limpiar_texto(new.motivo_no_encaja, 200);
  new.cita_id_externo      := public.limpiar_texto(new.cita_id_externo, 200);
  new.consentimiento_canal := lower(public.limpiar_texto(new.consentimiento_canal, 40));
  -- Textos largos
  new.resumen_ia            := public.limpiar_texto_largo(new.resumen_ia);
  new.preparacion_comercial := public.limpiar_texto_largo(new.preparacion_comercial);
  new.consentimiento_texto  := public.limpiar_texto_largo(new.consentimiento_texto, 1000);
  new.notas                 := public.limpiar_texto_largo(new.notas);

  -- Origen y estado: minúsculas; un origen desconocido queda como 'otro'
  new.origen := coalesce(lower(public.limpiar_texto(new.origen, 40)), 'otro');
  if new.origen = 'llamada' then new.origen := 'llamada_perdida'; end if;
  if new.origen not in ('formulario', 'whatsapp', 'llamada_perdida', 'manual', 'otro') then
    new.origen := 'otro';
  end if;
  new.estado := coalesce(lower(public.limpiar_texto(new.estado, 40)), 'nuevo');

  -- Teléfono y correo
  new.telefono := public.normalizar_telefono(new.telefono);
  new.email := lower(public.limpiar_texto(new.email, 160));
  if new.email is not null and new.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' then
    -- Un correo mal escrito no sirve para enviar nada: se conserva el anterior
    new.email := case when tg_op = 'UPDATE' then old.email end;
  end if;

  -- Plazo en meses: solo valores razonables (si no, se conserva el anterior)
  if new.plazo_meses is not null and (new.plazo_meses < 0 or new.plazo_meses > 600) then
    new.plazo_meses := case when tg_op = 'UPDATE' then old.plazo_meses end;
  end if;
  new.plazo_meses := round(new.plazo_meses, 1);

  -- Valores que nunca deben quedar vacíos
  new.paso_seguimiento := greatest(0, least(coalesce(new.paso_seguimiento, 0), 10));
  new.resena_dejada    := coalesce(new.resena_dejada, false);
  new.datos_ia         := coalesce(new.datos_ia, '{}'::jsonb);
  if new.consentimiento_texto is not null and new.consentimiento_fecha is null then
    new.consentimiento_fecha := now();
  end if;

  if tg_op = 'UPDATE' then
    new.id     := old.id;       -- el id y la fecha de alta no cambian nunca
    new.creado := old.creado;
    -- Quien pidió la baja no vuelve a recibir mensajes por una llamada perdida,
    -- un fallo o un cambio automático. Solo sale de la baja si rellena de nuevo
    -- el formulario aceptando el contacto (consentimiento nuevo).
    if old.estado = 'baja' and new.estado <> 'baja'
       and not (new.consentimiento_canal = 'formulario'
                and new.consentimiento_fecha > coalesce(old.consentimiento_fecha, '-infinity'::timestamptz)) then
      new.estado := 'baja';
    end if;
  end if;

  new.actualizado := now();
  return new;
end $$;

drop trigger if exists leads_antes_de_guardar on public.leads;
create trigger leads_antes_de_guardar
  before insert or update on public.leads
  for each row execute function public.leads_antes_de_guardar();

create or replace function public.mensajes_antes_de_guardar()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.texto := coalesce(public.limpiar_texto_largo(new.texto, 4000), '(mensaje sin texto)');
  new.rol   := lower(btrim(coalesce(new.rol, '')));
  new.canal := coalesce(lower(public.limpiar_texto(new.canal, 40)), 'whatsapp');
  if new.canal not in ('whatsapp', 'email', 'llamada', 'sms', 'formulario', 'interno') then
    new.canal := 'interno';
  end if;
  new.wa_message_id := public.limpiar_texto(new.wa_message_id, 200);
  return new;
end $$;

drop trigger if exists mensajes_antes_de_guardar on public.mensajes;
create trigger mensajes_antes_de_guardar
  before insert or update on public.mensajes
  for each row execute function public.mensajes_antes_de_guardar();

create or replace function public.eventos_antes_de_guardar()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.tipo    := coalesce(public.limpiar_texto(new.tipo, 80), 'sin_tipo');
  new.detalle := coalesce(new.detalle, '{}'::jsonb);
  return new;
end $$;

drop trigger if exists eventos_antes_de_guardar on public.eventos;
create trigger eventos_antes_de_guardar
  before insert or update on public.eventos
  for each row execute function public.eventos_antes_de_guardar();

-- Historial automático: alta del lead y cada cambio de estado quedan en eventos
create or replace function public.leads_registrar_cambios()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.eventos (lead_id, tipo, detalle)
    values (new.id, 'lead_creado', jsonb_build_object('origen', new.origen, 'estado', new.estado));
  elsif new.estado is distinct from old.estado then
    insert into public.eventos (lead_id, tipo, detalle)
    values (new.id, 'estado_cambiado', jsonb_build_object('de', old.estado, 'a', new.estado));
  end if;
  return null;
end $$;

drop trigger if exists leads_registrar_cambios on public.leads;
create trigger leads_registrar_cambios
  after insert or update on public.leads
  for each row execute function public.leads_registrar_cambios();

-- ---------------------------------------------------------------------
-- 6. Mensaje entrante de WhatsApp, en una sola llamada desde n8n
--    · Crea el lead si no existe (sin pisar su origen).
--    · Si estaba en seguimiento o perdido, lo devuelve a la conversación.
--    · Guarda el mensaje. Si Meta reenvía un mensaje ya guardado
--      (mismo p_wa_id), no hace nada y devuelve NULL: n8n no contesta dos veces.
-- ---------------------------------------------------------------------
create function public.registrar_mensaje_entrante(
  p_telefono text,
  p_texto    text,
  p_nombre   text default null,
  p_wa_id    text default null
)
returns public.leads
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tel  text := public.normalizar_telefono(p_telefono);
  v_lead public.leads;
  v_filas int;
begin
  if v_tel is null or v_tel !~ '^[1-9][0-9]{7,14}$' then
    raise exception 'Teléfono no válido en el mensaje entrante: %', coalesce(p_telefono, '(vacío)')
      using errcode = '22023';
  end if;

  insert into public.leads (origen, telefono, nombre, estado,
                            consentimiento_texto, consentimiento_fecha, consentimiento_canal)
  values ('whatsapp', v_tel, p_nombre, 'nuevo',
          'Escribió por iniciativa propia al WhatsApp de la empresa', now(), 'whatsapp')
  on conflict (telefono) do nothing;

  -- Guardar el mensaje primero: si ya estaba guardado, es un reenvío de Meta
  insert into public.mensajes (lead_id, rol, canal, texto, wa_message_id)
  select l.id, 'cliente', 'whatsapp', p_texto, p_wa_id
    from public.leads l
   where l.telefono = v_tel
  on conflict (wa_message_id) where wa_message_id is not null do nothing;
  get diagnostics v_filas = row_count;

  if v_filas = 0 then
    return null;
  end if;

  update public.leads
     set ultimo_msg_cliente = now(),
         paso_seguimiento   = case when estado in ('nuevo', 'cualificando', 'perdido') then 0 else paso_seguimiento end,
         estado             = case when estado = 'perdido' then 'cualificando' else estado end,
         nombre             = coalesce(nombre, public.limpiar_texto(p_nombre, 80))
   where telefono = v_tel
  returning * into v_lead;

  return v_lead;
end $$;

-- ---------------------------------------------------------------------
-- 7. Vistas para el panel
-- ---------------------------------------------------------------------
create view public.tablero with (security_invoker = true) as
select l.id, l.creado, l.actualizado, l.origen, l.nombre, l.empresa, l.telefono, l.email,
       l.necesita, l.cuando, l.plazo_meses, l.zona, l.presupuesto,
       l.estado, l.motivo_no_encaja, l.paso_seguimiento,
       l.cita_inicio, l.resumen_ia, l.ultimo_msg_cliente,
       round(extract(epoch from (now() - coalesce(l.ultimo_msg_cliente, l.creado))) / 3600, 1) as horas_sin_respuesta,
       (select m.texto from public.mensajes m
         where m.lead_id = l.id order by m.creado desc, m.id desc limit 1) as ultimo_mensaje
from public.leads l
order by l.creado desc;

create view public.embudo with (security_invoker = true) as
select estado, count(*) as leads,
       count(*) filter (where creado > now() - interval '30 days') as ultimos_30_dias
from public.leads
group by estado;

-- ---------------------------------------------------------------------
-- 8. Seguridad
--    RLS activado y sin políticas públicas: solo la clave secreta (n8n) entra.
--    Los permisos de Supabase solo se tocan si existen sus roles.
-- ---------------------------------------------------------------------
alter table public.leads    enable row level security;
alter table public.mensajes enable row level security;
alter table public.eventos  enable row level security;

revoke all on function public.registrar_mensaje_entrante(text, text, text, text) from public;

do $$
declare
  r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on public.leads, public.mensajes, public.eventos, public.tablero, public.embudo from %I', r);
      execute format('revoke all on function public.registrar_mensaje_entrante(text, text, text, text) from %I', r);
    end if;
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant all on public.leads, public.mensajes, public.eventos to service_role;
    grant select on public.tablero, public.embudo to service_role;
    grant execute on function public.registrar_mensaje_entrante(text, text, text, text) to service_role;
  end if;
end $$;

commit;

-- Para borrar a una persona que lo pida (RGPD), basta con borrar su fila en leads:
-- sus mensajes y eventos se borran solos.
--   delete from public.leads where telefono = '34600111222';
