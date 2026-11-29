
import { isAdminAuthenticated } from "./admin-auth.js";

function reply(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store, private",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function validId(id) {
  return Number.isSafeInteger(id) && id > 0;
}

export async function onRequestPost({ request, env }) {

  if (!(await isAdminAuthenticated(request, env))) {
    return reply({
      success: false,
      message: "Administrator login required."
    }, 401);
  }

  if (request.headers.get("Origin") !==
      new URL(request.url).origin) {
    return reply({
      success: false,
      message: "Request not permitted."
    }, 403);
  }

  if (!env.DB) {
    return reply({
      success: false,
      message: "Database unavailable."
    }, 503);
  }

  let body;

  try {
    body = await request.json();
  } catch {
    return reply({
      success: false,
      message: "Invalid request."
    }, 400);
  }

  if (body?.confirmed !== true) {
    return reply({
      success: false,
      message: "Deletion must be confirmed."
    }, 400);
  }

  try {

    // DELETE ENTIRE RSVP
    if (body.action === "delete_rsvp") {

      const rsvpId = Number(body.rsvp_id);

      if (!validId(rsvpId)) {
        return reply({
          success: false,
          message: "Invalid RSVP ID."
        }, 400);
      }

      const rsvp = await env.DB.prepare(`
        SELECT rsvp_id, lead_guest_name
        FROM rsvps
        WHERE rsvp_id = ?
      `).bind(rsvpId).first();

      if (!rsvp) {
        return reply({
          success: false,
          message: "RSVP not found."
        }, 404);
      }

      await env.DB.batch([

        env.DB.prepare(`
          DELETE FROM meal_choices
          WHERE guest_id IN (
            SELECT guest_id FROM guests
            WHERE rsvp_id = ?
          )
        `).bind(rsvpId),

        env.DB.prepare(`
          DELETE FROM guests
          WHERE rsvp_id = ?
        `).bind(rsvpId),

        env.DB.prepare(`
          DELETE FROM rsvps
          WHERE rsvp_id = ?
        `).bind(rsvpId)

      ]);

      return reply({
        success: true,
        message: "Entire RSVP deleted successfully."
      });
    }

    // DELETE INDIVIDUAL GUEST
    if (body.action === "delete_guest") {

      const guestId = Number(body.guest_id);

      if (!validId(guestId)) {
        return reply({
          success: false,
          message: "Invalid guest ID."
        }, 400);
      }

      const guest = await env.DB.prepare(`
        SELECT guest_id, rsvp_id,
               full_name, is_lead_guest
        FROM guests
        WHERE guest_id = ?
      `).bind(guestId).first();

      if (!guest) {
        return reply({
          success: false,
          message: "Guest not found."
        }, 404);
      }

      const remaining = await env.DB.prepare(`
        SELECT guest_id, full_name
        FROM guests
        WHERE rsvp_id = ?
        AND guest_id != ?
        ORDER BY full_name
      `).bind(guest.rsvp_id, guestId).all();

      // Do not leave an empty RSVP
      if (remaining.results.length === 0) {
        return reply({
          success: false,
          code: "LAST_GUEST",
          message: "This is the only guest on this RSVP. Please use Delete entire RSVP instead."
        }, 409);
      }

      const statements = [];

      // Require a replacement lead guest
      if (guest.is_lead_guest === 1) {

        const replacementId =
          Number(body.replacement_guest_id);

        const replacement = remaining.results.find(
          g => g.guest_id === replacementId
        );

        if (!replacement) {
          return reply({
            success: false,
            code: "REPLACEMENT_REQUIRED",
            message: "Please select a replacement lead guest.",
            candidates: remaining.results
          }, 409);
        }

        statements.push(
          env.DB.prepare(`
            UPDATE guests
            SET is_lead_guest = CASE
              WHEN guest_id = ? THEN 1
              ELSE 0
            END
            WHERE rsvp_id = ?
          `).bind(replacementId, guest.rsvp_id)
        );

        statements.push(
          env.DB.prepare(`
            UPDATE rsvps
            SET lead_guest_name = ?
            WHERE rsvp_id = ?
          `).bind(
            replacement.full_name,
            guest.rsvp_id
          )
        );
      }

      statements.push(

        env.DB.prepare(`
          DELETE FROM meal_choices
          WHERE guest_id = ?
        `).bind(guestId),

        env.DB.prepare(`
          DELETE FROM guests
          WHERE guest_id = ?
        `).bind(guestId),

        env.DB.prepare(`
          UPDATE rsvps
          SET updated_at = CURRENT_TIMESTAMP
          WHERE rsvp_id = ?
        `).bind(guest.rsvp_id)

      );

      await env.DB.batch(statements);

      return reply({
        success: true,
        message: "Guest deleted successfully."
      });
    }

    return reply({
      success: false,
      message: "Unknown action."
    }, 400);

  } catch (error) {

    console.error("Admin deletion failed", error);

    return reply({
      success: false,
      message: "Unable to complete deletion."
    }, 500);
  }
}

export async function onRequestGet() {
  return reply({
    success: false,
    message: "POST request required."
  }, 405);
}
