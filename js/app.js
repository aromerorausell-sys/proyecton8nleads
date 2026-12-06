/* Captación de leads con IA · demo en el navegador.
   Simula las 4 fases del sistema: la conversación del agente es un guion con reglas
   (en producción la escribe Claude desde n8n); la regla de encaje es la misma que en el flujo real. */
'use strict';

const EMPRESA = 'Instalaciones Bóreas';
const COMERCIAL = 'Laura';
const ENLACE_RESENA = 'g.page/r/boreas-ejemplo/review';
const ENLACE_AGENDA = 'cal.com/boreas-ejemplo/visita';
const HORA = 3600 * 1000;
const DIA = 24 * HORA;
const TIEMPO_RESPUESTA_CLIENTE = 50 * 1000;

const REGLA = {
  municipios: ['zaragoza', 'utebo', 'cuarte', 'cadrete', 'maria de huerva', 'la muela', 'villanueva de gallego', 'zuera', 'alfajarin', 'pastriz', 'la puebla de alfinden'],
  prefijos_cp: ['500', '501'],
  plazo_max_meses: 6
};

const SERVICIOS = [
  { etiqueta: 'Aerotermia', claves: ['aerotermia', 'bomba de calor'] },
  { etiqueta: 'Placas solares', claves: ['placa', 'solar', 'fotovolt'] },
  { etiqueta: 'Climatización', claves: ['aire acondicionado', 'climatiz', 'split'] }
];

const QUE_QUIERE = { 'Aerotermia': 'instalar aerotermia', 'Placas solares': 'poner placas solares', 'Climatización': 'climatizar la casa' };

const PREGUNTAS = {
  necesita: { texto: '¿Qué instalación tienes en mente?', chips: ['Aerotermia', 'Placas solares', 'Aire acondicionado', 'Reformar el baño'] },
  cuando: { texto: '¿Para cuándo te gustaría tenerlo?', chips: ['Cuanto antes', 'En 2 o 3 meses', 'El año que viene', 'No lo sé aún'] },
  zona: { texto: '¿En qué municipio o código postal es la obra?', chips: ['Zaragoza', 'Utebo', 'Huesca', '50015'] },
  presupuesto: { texto: '¿Tienes un presupuesto en mente? Si no lo sabes, no pasa nada.', chips: ['Unos 9.000 €', 'No lo sé'] }
};

const CANCELADO = Symbol('cancelado');
const movimientoReducido = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const $ = (id) => document.getElementById(id);

let estado = estadoInicial();

function estadoInicial() {
  const reloj = new Date();
  reloj.setHours(9, 11, 30, 0);
  while (reloj.getDay() === 0 || reloj.getDay() === 6) reloj.setDate(reloj.getDate() + 1); // la demo empieza en día laborable
  return {
    token: Symbol('partida'),
    reloj,
    nombre: '',
    datos: { necesita: null, cuando: null, plazo_meses: null, zona: null, presupuesto: null },
    preguntado: new Set(),
    preguntaActual: null,
    etapa: 'formulario', // formulario | cualificando | huecos | cita | resena | cerrado
    seguimientoActivo: false,
    perdido: false,
    baja: false
  };
}

// ---------- Utilidades ----------
const limpiar = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const fmtReloj = (d) => d.toLocaleString('es-ES', { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const fmtCita = (d) => d.toLocaleString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
const fmtBoton = (d) => d.toLocaleString('es-ES', { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmtHora = (d) => d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

function el(tag, props = {}, ...hijos) {
  const nodo = document.createElement(tag);
  Object.assign(nodo, props);
  for (const h of hijos) if (h != null) nodo.append(h);
  return nodo;
}

async function pausa(ms) {
  const token = estado.token;
  await new Promise((r) => setTimeout(r, movimientoReducido ? Math.min(ms, 150) : ms));
  if (token !== estado.token) throw CANCELADO;
}

// Ejecuta una secuencia; la cancelación por reinicio no es un error, el resto sí se registra
function correr(fn) {
  return (...args) => Promise.resolve().then(() => fn(...args)).catch((e) => { if (e !== CANCELADO) console.error(e); });
}

// ---------- Panel ----------
function avanzarReloj(ms) {
  estado.reloj = new Date(estado.reloj.getTime() + ms);
  const r = $('reloj');
  r.textContent = fmtReloj(estado.reloj);
  r.parentElement.classList.remove('salta');
  void r.parentElement.offsetWidth;
  r.parentElement.classList.add('salta');
}

function registrar(tipo, texto) {
  const lista = $('registro');
  lista.querySelector('.vacio')?.remove();
  lista.append(el('li', { className: tipo },
    el('time', { textContent: fmtReloj(estado.reloj) }),
    el('i', { className: 'punto ' + tipo }),
    el('span', { textContent: texto })));
  lista.scrollTop = lista.scrollHeight;
}

function setFase(n, parada = false) {
  for (const li of $('fases-lead').children) {
    const f = Number(li.dataset.fase);
    li.className = f < n ? 'hecha' : f === n ? (parada ? 'parada' : 'actual') : '';
  }
}

function faseActual() {
  const li = document.querySelector('#fases-lead .actual, #fases-lead .parada');
  return li ? Number(li.dataset.fase) : 1;
}

function setEstado(texto, tono) {
  const e = $('estado');
  e.textContent = texto;
  e.dataset.tono = tono;
}

function pintarFicha() {
  const d = estado.datos;
  for (const dd of document.querySelectorAll('#ficha dd')) {
    const valor = d[dd.dataset.campo] || '—';
    if (dd.textContent === valor) continue;
    dd.textContent = valor;
    dd.classList.remove('nuevo');
    void dd.offsetWidth;
    if (valor !== '—') dd.classList.add('nuevo');
  }
  const completo = Boolean(d.necesita && d.cuando && d.zona);
  $('json').textContent = JSON.stringify({
    nombre: estado.nombre || null, empresa: null, necesita: d.necesita, cuando: d.cuando,
    plazo_meses: d.plazo_meses, zona: d.zona, presupuesto: d.presupuesto, completo, baja: estado.baja
  }, null, 2);
}

function pintarMandos(lista) {
  const cont = $('mandos');
  cont.replaceChildren();
  const todos = estado.etapa === 'formulario' ? lista : [...lista, { texto: 'Empezar de nuevo', clase: 'reinicio', accion: reiniciar }];
  for (const m of todos) {
    cont.append(el('button', { type: 'button', className: 'mando ' + (m.clase || ''), onclick: m.accion },
      m.texto, m.sub ? el('small', { textContent: m.sub }) : null));
  }
}

function pintarAccionPersona(texto, sub, accion) {
  const cont = $('acciones-persona');
  cont.replaceChildren();
  if (!texto) return;
  cont.append(el('button', { type: 'button', className: 'boton-persona', onclick: accion }, texto, el('small', { textContent: sub })));
}

// ---------- Chat ----------
function burbuja(rol, texto, extra) {
  const lista = $('mensajes');
  const contenido = rol === 'sistema' ? el('span', { textContent: texto }) : document.createTextNode(texto);
  const li = el('li', { className: 'burbuja ' + rol }, contenido, extra || null);
  if (rol !== 'sistema') li.append(el('time', { textContent: fmtHora(estado.reloj) }));
  lista.append(li);
  lista.scrollTop = lista.scrollHeight;
  return li;
}

function bloquearEntrada(bloquear) {
  $('caja').disabled = bloquear;
  $('escribir').querySelector('button').disabled = bloquear;
}

async function iaEscribe(texto, extra) {
  bloquearEntrada(true);
  $('estado-escribiendo').textContent = 'escribiendo…';
  const indicador = el('li', { className: 'burbuja ia' }, el('span', { className: 'escribiendo', ariaLabel: 'escribiendo' }, el('i'), el('i'), el('i')));
  $('mensajes').append(indicador);
  $('mensajes').scrollTop = $('mensajes').scrollHeight;
  try {
    await pausa(Math.min(1500, 450 + texto.length * 11));
  } finally {
    indicador.remove();
    $('estado-escribiendo').textContent = 'asistente de IA';
    bloquearEntrada(estado.baja);
  }
  return burbuja('ia', texto, extra);
}

function pintarSugerencias(chips = [], conParar = true) {
  const cont = $('sugerencias');
  cont.replaceChildren();
  for (const c of chips) cont.append(el('button', { type: 'button', textContent: c, onclick: () => enviarCliente(c) }));
  if (conParar && chips.length) {
    cont.append(el('button', { type: 'button', className: 'parar', textContent: 'No quiero que me escribáis', onclick: () => enviarCliente('No quiero que me escribáis') }));
  }
}

// ---------- Interpretación de respuestas (en producción: Claude) ----------
function servicioDe(texto) {
  const t = limpiar(texto);
  return SERVICIOS.find((s) => s.claves.some((c) => t.includes(c)))?.etiqueta || null;
}

function mesesHasta(mes) {
  return ((mes - estado.reloj.getMonth() + 12) % 12) || 12;
}

function plazoDe(texto) {
  const t = limpiar(texto);
  if (/no (lo )?se|ni idea|depende|sin prisa/.test(t)) return null;
  if (/cuanto antes|lo antes|urgente|ya mismo|esta semana|este mes|\bya\b/.test(t)) return 0.5;
  const meses = t.match(/(\d+)\s*(?:o|a|-|y)?\s*(\d+)?\s*mes/);
  if (meses) return Number(meses[2] || meses[1]);
  const semanas = t.match(/(\d+)\s*semana/);
  if (semanas) return Math.max(0.25, Number(semanas[1]) / 4);
  if (/ano que viene|proximo ano|un ano|el ano/.test(t)) return 12;
  if (/primavera/.test(t)) return mesesHasta(3);
  if (/verano/.test(t)) return mesesHasta(6);
  if (/otono/.test(t)) return mesesHasta(9);
  return null;
}

const pideBaja = (t) => /\bno\b.{0,20}(escrib|molest|contact)|darme de baja|\bbaja\b|dejad de|no me interesa/.test(limpiar(t));
const preguntaPrecio = (t) => /cuanto (cuesta|vale|sale|costaria)|precio|que coste/.test(limpiar(t));

function evaluarRegla() {
  const d = estado.datos;
  const zona = limpiar(d.zona);
  const cp = (zona.match(/\b\d{5}\b/) || [])[0];
  return {
    servicio: Boolean(servicioDe(d.necesita)),
    zona: REGLA.municipios.some((m) => zona.includes(m)) || Boolean(cp && REGLA.prefijos_cp.some((p) => cp.startsWith(p))),
    plazo: d.plazo_meses == null || d.plazo_meses <= REGLA.plazo_max_meses
  };
}

function siguientePregunta() {
  const d = estado.datos;
  if (!d.necesita) return 'necesita';
  if (!d.cuando) return 'cuando';
  if (!d.zona) return 'zona';
  if (!estado.preguntado.has('presupuesto')) return 'presupuesto';
  return null;
}

// ---------- Fase 1: captar ----------
async function enviarFormulario(f) {
  const nombre = f.nombre.value.trim();
  const telefono = f.telefono.value.replace(/\D/g, '');
  const error = $('error-form');
  if (nombre.length < 2) { error.textContent = 'Escribe tu nombre para que sepamos cómo llamarte.'; f.nombre.focus(); return; }
  if (telefono.length < 9) { error.textContent = 'El teléfono necesita 9 cifras.'; f.telefono.focus(); return; }
  if (!f.acepta.checked) { error.textContent = 'Sin tu permiso no podemos escribirte. Marca la casilla para seguir.'; return; }
  error.textContent = '';

  estado.nombre = nombre.split(/\s+/)[0].slice(0, 20);
  const mensaje = f.mensaje.value.trim();
  estado.datos.necesita = servicioDe(mensaje) || (mensaje.split(/\s+/).length >= 3 ? mensaje.slice(0, 60) : null);
  estado.etapa = 'cualificando';

  $('formulario').hidden = true;
  $('chat').hidden = false;
  $('ficha-nombre').textContent = nombre.slice(0, 40);
  $('ficha-sub').textContent = 'Entró por el formulario web · +34 ' + telefono.slice(-9).replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
  setFase(1);
  setEstado('Cualificando · lo lleva la IA', 'ia');
  registrar('sistema', 'Entra un lead por el formulario web. Se guarda el consentimiento con texto y fecha.');
  pintarFicha();
  pintarMandos([]);

  await pausa(700);
  avanzarReloj(40 * 1000);
  registrar('ia', 'La IA escribe por WhatsApp a los 40 segundos');
  await iaEscribe(`Hola ${estado.nombre}, soy el asistente de IA de ${EMPRESA}. Te hago un par de preguntas rápidas y luego te atiende ${COMERCIAL}, nuestra comercial.`);
  const servicio = servicioDe(estado.datos.necesita);
  await preguntar(servicio ? `Veo que te interesa ${servicio.toLowerCase()}. ` : '');
}

async function preguntar(prefijo = '') {
  const campo = siguientePregunta();
  if (!campo) return completar();
  estado.preguntaActual = campo;
  estado.preguntado.add(campo);
  await iaEscribe(prefijo + PREGUNTAS[campo].texto);
  pintarSugerencias(PREGUNTAS[campo].chips);
  mostrarMandosConversacion();
}

function mostrarMandosConversacion() {
  pintarMandos([{ texto: 'Me quedo callado', sub: 'Mira qué hace el sistema si el cliente deja de contestar', accion: correr(seguimiento) }]);
}

function enviarCliente(texto) {
  const limpio = String(texto).trim().slice(0, 300);
  if (!limpio || estado.baja || $('caja').disabled) return;
  correr(responder)(limpio);
}

async function responder(texto) {
  avanzarReloj(TIEMPO_RESPUESTA_CLIENTE);
  burbuja('cliente', texto);
  pintarSugerencias([]);

  if (estado.seguimientoActivo || estado.perdido) {
    estado.seguimientoActivo = false;
    estado.perdido = false;
    setFase(1);
    setEstado('Cualificando · lo lleva la IA', 'ia');
    registrar('ia', 'Ha contestado: vuelve a la fase 1 y el seguimiento se pone a cero');
  }

  if (pideBaja(texto)) return darDeBaja();

  if (preguntaPrecio(texto) && estado.preguntaActual !== 'presupuesto') {
    await iaEscribe(`El precio te lo concreta ${COMERCIAL} en la visita: depende de la casa y no quiero darte una cifra que luego no se cumpla.`);
    if (estado.preguntaActual) {
      await iaEscribe(PREGUNTAS[estado.preguntaActual].texto);
      pintarSugerencias(PREGUNTAS[estado.preguntaActual].chips);
    }
    return;
  }

  if (estado.etapa === 'huecos') {
    await iaEscribe(`Para reservar, pulsa una de las dos horas de arriba. Si no te viene ninguna, dímelo y te llama ${COMERCIAL}.`);
    return;
  }
  if (estado.etapa !== 'cualificando') {
    registrar('persona', `Mensaje fuera de la fase de la IA: se avisa a ${COMERCIAL} por correo`);
    await iaEscribe(`Se lo paso a ${COMERCIAL} y te contesta ella.`);
    return;
  }

  guardarRespuesta(estado.preguntaActual, texto);
  pintarFicha();
  await preguntar();
}

function guardarRespuesta(campo, texto) {
  const d = estado.datos;
  if (campo === 'necesita') d.necesita = servicioDe(texto) || texto.slice(0, 60);
  else if (campo === 'cuando') { d.cuando = texto.slice(0, 40); d.plazo_meses = plazoDe(texto); }
  else if (campo === 'zona') d.zona = texto.slice(0, 40);
  else if (campo === 'presupuesto') d.presupuesto = /no (lo )?s[eé]/i.test(texto) ? 'No lo sabe' : texto.slice(0, 40);
}

async function completar() {
  estado.preguntaActual = null;
  await iaEscribe('Perfecto, con esto ya está. Lo reviso y te digo algo enseguida.');
  registrar('sistema', 'Datos completos: se aplica la regla de encaje del equipo');
  pintarMandos([]);

  const resultado = evaluarRegla();
  for (const clave of ['servicio', 'zona', 'plazo']) {
    await pausa(450);
    document.querySelector(`[data-regla="${clave}"]`).className = resultado[clave] ? 'ok' : 'no';
  }
  await pausa(400);

  if (resultado.servicio && resultado.zona && resultado.plazo) return ofrecerHuecos();

  const motivo = Object.entries(resultado).filter(([, ok]) => !ok).map(([k]) => k).join(' y ');
  estado.etapa = 'cerrado';
  setFase(1, true);
  setEstado('No encaja: ' + motivo, 'perdido');
  registrar('sistema', `No encaja (${motivo}). Respuesta amable y fin: no entra en seguimiento`);
  avanzarReloj(2 * 60 * 1000);
  await iaEscribe('Gracias por contarnos tu proyecto. Ahora mismo no es algo que podamos atender bien, así que preferimos no hacerte perder el tiempo. Si cambia algo, escríbenos cuando quieras.');
  pintarMandos([]);
}

function huecosLibres() {
  const dias = [];
  const d = new Date(estado.reloj.getTime() + 20 * HORA);
  while (dias.length < 2) {
    if (d.getDay() !== 0 && d.getDay() !== 6) dias.push(new Date(d));
    d.setDate(d.getDate() + 1);
  }
  dias[0].setHours(10, 0, 0, 0);
  dias[1].setHours(17, 30, 0, 0);
  return dias;
}

async function ofrecerHuecos() {
  estado.etapa = 'huecos';
  setEstado('Encaja · ofreciendo cita', 'ia');
  registrar('ia', `Encaja: pide dos huecos libres a la agenda de ${COMERCIAL} (Cal.com)`);
  avanzarReloj(60 * 1000);
  const botones = el('div', { className: 'botones' });
  for (const h of huecosLibres()) {
    botones.append(el('button', { type: 'button', textContent: fmtBoton(h), onclick: (ev) => correr(elegirHueco)(h, ev.currentTarget) }));
  }
  await iaEscribe(`Lo que nos cuentas encaja con lo que hacemos. ¿Te viene bien alguna de estas horas para que ${COMERCIAL} vaya a verlo?`, botones);
  mostrarMandosConversacion();
}

// ---------- Fase 2: seguimiento ----------
async function seguimiento() {
  if (estado.seguimientoActivo) return;
  estado.seguimientoActivo = true;
  pintarMandos([]);
  pintarSugerencias([]);
  registrar('sistema', 'El cliente deja de contestar a mitad de conversación');
  const ref = estado.reloj.getTime();
  const irA = (ms) => avanzarReloj(ref + ms - estado.reloj.getTime());

  const pasos = [
    async () => {
      irA(2 * HORA);
      setFase(2);
      setEstado(`Seguimiento · ${COMERCIAL} tiene que llamar`, 'persona');
      registrar('persona', `2 h sin respuesta: aviso a ${COMERCIAL} para que llame ella (esto no se automatiza)`);
    },
    async () => {
      irA(DIA);
      setEstado('Seguimiento · día 1', 'ia');
      registrar('ia', 'Día 1: WhatsApp de seguimiento (plantilla aprobada por Meta)');
      await iaEscribe(`Hola ${estado.nombre}, ¿seguimos con lo de tu instalación? Si te viene mejor, te llamamos.`);
    },
    async () => {
      irA(3 * DIA);
      setEstado('Seguimiento · día 3', 'ia');
      registrar('ia', 'Día 3: correo con enlace para elegir hora en la agenda');
      burbuja('sistema', `Correo nuevo de ${EMPRESA}: «Tu consulta sobre la instalación»`);
    },
    async () => {
      irA(7 * DIA);
      setEstado('Seguimiento · día 7, último aviso', 'ia');
      registrar('ia', 'Día 7: último WhatsApp y correo. No habrá más.');
      await iaEscribe(`Último mensaje, ${estado.nombre}: no queremos insistir. Si quieres retomarlo, aquí tienes la agenda: ${ENLACE_AGENDA}`);
    },
    async () => {
      irA(9 * DIA);
      estado.perdido = true;
      estado.seguimientoActivo = false;
      setFase(2, true);
      setEstado('Perdido · sin respuesta', 'perdido');
      registrar('perdido', 'Sin respuesta tras cuatro recordatorios: se cierra como perdido');
      pintarMandos([]);
    }
  ];

  for (const paso of pasos) {
    await pausa(1300);
    if (!estado.seguimientoActivo) return;
    await paso();
  }
}

async function darDeBaja() {
  estado.baja = true;
  estado.etapa = 'cerrado';
  estado.seguimientoActivo = false;
  const fase = faseActual();
  await iaEscribe('Entendido, perdona la molestia. No te volveremos a escribir.');
  bloquearEntrada(true);
  setFase(fase, true);
  setEstado('Baja · no se le vuelve a escribir', 'perdido');
  registrar('perdido', 'Pide que no le escriban: se para todo y queda registrado');
  pintarSugerencias([]);
  pintarMandos([]);
}

// ---------- Fase 3: reunión ----------
async function elegirHueco(hueco, boton) {
  if (estado.etapa !== 'huecos') return;
  estado.etapa = 'cita';
  estado.seguimientoActivo = false;
  for (const b of boton.parentElement.children) b.disabled = true;
  boton.classList.add('elegido');
  burbuja('cliente', fmtBoton(hueco));
  pintarMandos([]);
  registrar('ia', `Cita reservada en el calendario de ${COMERCIAL}`);
  await iaEscribe(`Hecho: cita confirmada para el ${fmtCita(hueco)}. ${COMERCIAL} irá a verlo. El día antes te lo recordamos.`);
  setFase(3);
  setEstado('Cita · ' + fmtBoton(hueco), 'ia');
  await pausa(600);
  pintarResumen(hueco);
  registrar('ia', 'La IA resume la conversación y prepara la visita');
  registrar('sistema', `Programados: recordatorio al cliente el día antes y aviso a ${COMERCIAL} 15 minutos antes`);
  pintarMandos([{ texto: 'Avanzar hasta la visita', sub: 'Recordatorio al cliente y aviso al comercial', accion: correr(() => irAVisita(hueco)) }]);
}

function pintarResumen(hueco) {
  const d = estado.datos;
  const servicio = servicioDe(d.necesita);
  const preguntas = {
    'Aerotermia': ['¿Qué calefacción tiene ahora y de qué año es?', '¿Metros de la vivienda y número de plantas?', '¿Hay sitio en el exterior para la unidad?'],
    'Placas solares': ['¿Orientación y tipo de tejado?', '¿Consumo medio de luz al mes?', '¿Le interesa batería o solo autoconsumo?'],
    'Climatización': ['¿Cuántas estancias quiere climatizar?', '¿Tiene preinstalación?', '¿Dónde iría la unidad exterior?']
  }[servicio] || ['¿Qué quiere conseguir exactamente?'];
  const dudas = servicio === 'Placas solares' ? 'ayudas disponibles y plazos de legalización' : 'ayudas disponibles y ruido de la unidad exterior';
  const presupuesto = d.presupuesto ? String(d.presupuesto).toLowerCase() : 'no lo ha dicho';

  $('resumen-texto').replaceChildren(
    el('p', { textContent: `${estado.nombre} quiere ${QUE_QUIERE[servicio] || String(d.necesita).toLowerCase()} ${/^\d{5}$/.test(d.zona) ? 'en el CP ' + d.zona : 'en ' + d.zona}. Plazo: ${String(d.cuando).toLowerCase()}. Presupuesto: ${presupuesto}.` }),
    el('p', { textContent: 'Preguntas para la visita:' }),
    el('ul', {}, ...preguntas.map((p) => el('li', { textContent: p }))),
    el('p', { textContent: `Dudas que probablemente saque: ${dudas}.` })
  );
  $('resumen').hidden = false;
  $('ficha-sub').textContent = 'Visita el ' + fmtCita(hueco);
}

async function irAVisita(hueco) {
  pintarMandos([]);
  const recordatorio = new Date(hueco);
  recordatorio.setDate(recordatorio.getDate() - 1);
  recordatorio.setHours(18, 0, 0, 0);
  if (recordatorio > estado.reloj) {
    avanzarReloj(recordatorio.getTime() - estado.reloj.getTime());
    registrar('ia', 'Día antes: recordatorio al cliente con enlace para cambiar la cita');
    await iaEscribe(`Hola ${estado.nombre}, te recordamos la visita de mañana a las ${fmtHora(hueco)}. Si necesitas cambiarla: ${ENLACE_AGENDA}`);
    await pausa(1100);
  }
  avanzarReloj(hueco.getTime() - 15 * 60 * 1000 - estado.reloj.getTime());
  registrar('sistema', `Aviso a ${COMERCIAL}: visita en 15 minutos, con el resumen`);
  await pausa(700);
  avanzarReloj(15 * 60 * 1000);
  registrar('persona', `${COMERCIAL} hace la visita y presupuesta. Precio y plazos los pone una persona.`);
  pintarAccionPersona(`${COMERCIAL}: marcar trabajo como terminado`, 'Esto lo hace una persona desde su panel', correr(terminarTrabajo));
  pintarMandos([]);
}

// ---------- Fase 4: reseña ----------
async function terminarTrabajo() {
  pintarAccionPersona(null);
  estado.etapa = 'resena';
  avanzarReloj(12 * DIA);
  registrar('persona', `${COMERCIAL} marca el trabajo como terminado`);
  setFase(4);
  setEstado('Terminado · toca pedir reseña', 'ia');
  await pausa(1000);
  const manana = new Date(estado.reloj.getTime() + DIA);
  manana.setHours(11, 0, 0, 0);
  avanzarReloj(manana.getTime() - estado.reloj.getTime());
  registrar('ia', 'Al día siguiente: se pide reseña en Google (a todos, sin regalos a cambio)');
  await iaEscribe(`Hola ${estado.nombre}, gracias por confiar en ${EMPRESA}. Si te ha gustado el trabajo, una reseña en Google nos ayuda mucho: ${ENLACE_RESENA}`);
  pintarRespuestasResena();
}

function cerrarComoCliente(texto) {
  setEstado(texto, 'ia');
  registrar('sistema', 'Queda guardada como cliente para una venta futura');
  estado.etapa = 'cerrado';
  pintarMandos([]);
}

function pintarRespuestasResena() {
  const cont = $('sugerencias');
  const yaDejada = correr(async () => {
    cont.replaceChildren();
    burbuja('cliente', 'Ya la he dejado');
    await iaEscribe(`¡Muchas gracias, ${estado.nombre}! Aquí nos tienes para lo que necesites.`);
    cerrarComoCliente('Cliente · reseña dejada');
  });
  const recordar = correr(async () => {
    pintarMandos([]);
    avanzarReloj(4 * DIA);
    registrar('ia', 'Día 4: único recordatorio de reseña. No habrá más.');
    await iaEscribe(`Hola ${estado.nombre}, solo te lo recordamos una vez: si tienes un minuto, tu opinión en Google nos ayuda mucho. ¡Gracias!`);
    cerrarComoCliente('Cliente · guardado para venta futura');
  });
  const ahoraNo = () => {
    cont.replaceChildren();
    burbuja('cliente', 'Ahora no, gracias');
    pintarMandos([{ texto: 'Pasar 4 días', sub: 'Un único recordatorio amable', accion: recordar }]);
  };
  cont.replaceChildren(
    el('button', { type: 'button', textContent: 'Ya la he dejado', onclick: yaDejada }),
    el('button', { type: 'button', textContent: 'Ahora no', onclick: ahoraNo })
  );
}

// ---------- Reinicio ----------
function reiniciar() {
  estado = estadoInicial();
  $('mensajes').replaceChildren();
  $('sugerencias').replaceChildren();
  $('registro').replaceChildren(el('li', { className: 'vacio', textContent: 'Aquí aparece cada cosa que hace el sistema, con su hora.' }));
  $('formulario').hidden = false;
  $('chat').hidden = true;
  $('resumen').hidden = true;
  $('ficha-nombre').textContent = 'Sin leads todavía';
  $('ficha-sub').textContent = 'Rellena el formulario del móvil para que entre uno.';
  $('reloj').textContent = fmtReloj(estado.reloj);
  for (const li of document.querySelectorAll('#regla li')) li.className = '';
  setFase(0);
  setEstado('Esperando', 'neutro');
  pintarAccionPersona(null);
  pintarMandos([]);
  bloquearEntrada(false);
  pintarFicha();
}

// ---------- Arranque ----------
$('formulario').addEventListener('submit', (ev) => {
  ev.preventDefault();
  correr(enviarFormulario)(ev.target);
});
$('escribir').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const caja = $('caja');
  const texto = caja.value;
  caja.value = '';
  enviarCliente(texto);
});
reiniciar();
