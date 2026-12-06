# Captación de leads con IA

Este sistema contesta a cada contacto de un negocio en menos de un minuto. Después lo cualifica, le hace un seguimiento sin agobiar, le pone la cita en la agenda del comercial y, cuando el trabajo está terminado, le pide la reseña. La IA contesta, persigue y ordena; vender sigue siendo cosa de una persona.

La idea y las cuatro fases salen de la guía pública [«Sistema de captación de leads con IA»](https://recursos.skalaia.es/sistema-captacion-leads) de Skala. La demo, los flujos y el código son implementación propia.

## Qué hay aquí

| Ruta | Qué es |
|---|---|
| [index.html](index.html) | Demo interactiva: escribes como si fueras el cliente y ves el panel del comercial. Funciona entera en el navegador, con respuestas simuladas y una empresa ficticia. |
| [n8n/01-captar.json](n8n/01-captar.json) | Fase 1. Recibe el formulario web, la llamada perdida o el WhatsApp entrante, pasa al agente de IA, aplica la regla de encaje, busca huecos en Cal.com y cierra la cita. |
| [n8n/02-seguimiento.json](n8n/02-seguimiento.json) | Fase 2. Cada 15 minutos busca a quien ha dejado de contestar. A las 2 h avisa al comercial; luego envía un WhatsApp el día 1, un correo el día 3 y un mensaje final el día 7, y el día 9 marca el lead como perdido. |
| [n8n/03-reunion-resenas.json](n8n/03-reunion-resenas.json) | Fases 3 y 4. Prepara el resumen de la visita, envía los recordatorios y pide la reseña con un único recordatorio. |
| [supabase/schema.sql](supabase/schema.sql) | Base de datos: leads, mensajes, eventos, la función que registra cada mensaje entrante y la vista del tablero. Lleva RLS activado. |
| [prompts/agente-cualificacion.md](prompts/agente-cualificacion.md) | Prompt del agente y el contrato JSON que devuelve en cada mensaje. |

## Ver la demo

En línea: https://aromerorausell-sys.github.io/proyecton8nleads/

En local:

```bash
python3 -m http.server 5182
```

Después abre http://localhost:5182. También funciona abriendo `index.html` con doble clic.

## Montar el sistema real

1. Ejecuta `supabase/schema.sql` en un proyecto de Supabase alojado en una región de la UE.
2. En n8n, crea cinco credenciales de tipo *Header Auth*:
   - Supabase: cabecera `apikey`, con la clave *service role*.
   - Claude API: cabecera `x-api-key`.
   - WhatsApp Cloud API: cabecera `Authorization: Bearer …`.
   - Cal.com: cabecera `Authorization: Bearer …`.
   - Brevo: cabecera `api-key`.
3. Importa los tres JSON y asigna las credenciales en los nodos HTTP.
4. Rellena el nodo **Config** de cada flujo con los datos del negocio:
   - empresa;
   - URL de Supabase;
   - ID del número de WhatsApp;
   - tipo de evento de Cal.com;
   - comercial;
   - regla de encaje.
5. Pide a Meta que apruebe las plantillas de WhatsApp: `saludo_ia`, `llamada_perdida`, `seguimiento_d1`, `seguimiento_d3`, `seguimiento_d7` y `recordatorio_cita`.
6. Configura los webhooks:
   - En Meta, apunta a `/webhook/whatsapp` (cambia antes `CAMBIA-ESTE-TOKEN`).
   - En Cal.com, apunta a `/webhook/cita-confirmada`.
   - En el formulario de la web, apunta a `/webhook/lead-formulario`.

Ninguna clave va en los archivos: todas se guardan en las credenciales de n8n.

## Estado

- **Demo:** probada en el navegador con estos recorridos:
  - un lead que encaja, de principio a fin, hasta que deja la reseña;
  - un lead en seguimiento que acaba como perdido y vuelve a escribir;
  - un lead que no encaja;
  - un cliente que pregunta por el precio.
- **Flujos de n8n:** su estructura y su sintaxis están validadas, pero **todavía no se han probado contra las APIs reales**. Antes de ponerlos en producción, pruébalos con datos de prueba.
- **Pendiente:** la petición de reseña y su recordatorio salen como texto libre de WhatsApp. WhatsApp solo deja enviar texto libre en las 24 horas siguientes al último mensaje del cliente. Pasado ese plazo hay que convertirlos en plantillas aprobadas (por ejemplo, `pedir_resena`).

## Lo legal, dentro desde el principio

- Se avisa de que quien escribe es una IA (art. 50 del Reglamento europeo de IA).
- Solo se escribe a quien lo ha pedido, y el consentimiento se guarda con su texto y su fecha (LSSI).
- La baja es inmediata y solo se guardan los datos necesarios (RGPD).
- La reseña se pide a todos los clientes y sin dar nada a cambio (política de Google).
