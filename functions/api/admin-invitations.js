import { isAdminAuthenticated } from './admin-auth.js';

function reply(data, status = 200) {
  return Response.json(data, {status, headers: {
    'Cache-Control': 'no-store, private',
    'X-Content-Type-Options': 'nosniff'
  }});
}
function code() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), b => alphabet[b & 31]).join('');
}
async function list(env) {
  const {results} = await env.DB.prepare(`SELECT r.rsvp_id, r.lead_guest_name,
    i.invitation_id, i.invitation_code, i.invitation_sent_at, i.response_received_at,
    i.created_at, i.updated_at FROM rsvps r LEFT JOIN invitations i ON i.rsvp_id=r.rsvp_id
    ORDER BY r.lead_guest_name, r.rsvp_id`).all();
  const guests = await env.DB.prepare(`SELECT guest_id,rsvp_id,full_name,attendance,is_lead_guest FROM guests ORDER BY rsvp_id,is_lead_guest DESC,guest_id`).all();
  return results.map(r => ({...r, guests: guests.results.filter(g=>g.rsvp_id===r.rsvp_id), invitation_url: r.invitation_code ? 'https://16august.co.uk/rsvp.html?invite='+encodeURIComponent(r.invitation_code) : null}));
}
export async function onRequestGet({request,env}) {
  if (!(await isAdminAuthenticated(request,env))) return reply({success:false,message:'Administrator login required.'},401);
  if (!env.DB) return reply({success:false,message:'Database unavailable.'},503);
  try { return reply({success:true,invitations:await list(env)}); }
  catch(error) { console.error('Invitation list failed',error); return reply({success:false,message:'Unable to retrieve invitations.'},500); }
}
export async function onRequestPost({request,env}) {
  if (!(await isAdminAuthenticated(request,env))) return reply({success:false,message:'Administrator login required.'},401);
  if (request.headers.get('Origin')!==new URL(request.url).origin) return reply({success:false,message:'Request not permitted.'},403);
  if (!env.DB) return reply({success:false,message:'Database unavailable.'},503);
  let body; try { body=await request.json(); } catch { return reply({success:false,message:'Invalid request.'},400); }
  const id=body?.rsvp_id, action=body?.action;
  if (!Number.isSafeInteger(id)||id<1||!['generate','regenerate','mark_sent','mark_unsent'].includes(action)) return reply({success:false,message:'Invalid invitation action.'},400);
  try {
    const group=await env.DB.prepare('SELECT rsvp_id FROM rsvps WHERE rsvp_id=? AND EXISTS (SELECT 1 FROM guests WHERE guests.rsvp_id=rsvps.rsvp_id)').bind(id).first();
    if (!group) return reply({success:false,message:'Guest group not found.'},404);
    if(action==='generate') {
      await env.DB.prepare('INSERT INTO invitations (rsvp_id,invitation_code) VALUES (?,?) ON CONFLICT(rsvp_id) DO NOTHING').bind(id,code()).run();
    } else {
      if(action==='regenerate' && body.confirmed!==true) return reply({success:false,message:'Please confirm replacement of the existing code.'},400);
      const sql=action==='regenerate' ? 'UPDATE invitations SET invitation_code=?, invitation_sent_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE rsvp_id=?' : action==='mark_sent' ? 'UPDATE invitations SET invitation_sent_at=COALESCE(invitation_sent_at,CURRENT_TIMESTAMP), updated_at=CURRENT_TIMESTAMP WHERE rsvp_id=?' : 'UPDATE invitations SET invitation_sent_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE rsvp_id=?';
      const result=await (action==='regenerate'?env.DB.prepare(sql).bind(code(),id):env.DB.prepare(sql).bind(id)).run();
      if(!result.meta.changes) return reply({success:false,message:'Generate an invitation first.'},404);
    }
    return reply({success:true,invitations:await list(env)});
  } catch(error) { console.error('Invitation update failed',error); return reply({success:false,message:'Unable to update invitation.'},500); }
}
