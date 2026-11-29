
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

function clean(value, max = 250) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

export async function onRequestPost({ request, env }) {

  // Require administrator authentication
  if (!(await isAdminAuthenticated(request, env))) {
    return reply({
      success: false,
      message: "Administrator login required."
    }, 401);
  }

  // Prevent cross-site requests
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

  try {

    // EDIT INDIVIDUAL GUEST
    if (body?.action === "update_guest") {

      const guestId = Number(body.guest_id);
      const name = clean(body.full_name);
      const attendance = body.attendance;

      if (!Number.isSafeInteger(guestId) ||
          guestId < 1 || !name ||
          !["accepted", "declined", "pending"]
            .includes(attendance)) {
        return reply({
          success: false,
          message: "Invalid guest details."
        }, 400);
      }

      const guest = await env.DB.prepare(`
        SELECT guest_id, rsvp_id, is_lead_guest
        FROM guests
        WHERE guest_id = ?
      `).bind(guestId).first();

      if (!guest) {
        return reply({
          success: false,
          message: "Guest not found."
        }, 404);
      }

      const statements = [];

      statements.push(
        env.DB.prepare(`
          UPDATE guests
          SET full_name = ?, attendance = ?
          WHERE guest_id = ?
        `).bind(name, attendance, guestId)
      );

      // Keep the lead guest name consistent
      if (guest.is_lead_guest === 1) {
        statements.push(
          env.DB.prepare(`
            UPDATE rsvps
            SET lead_guest_name = ?
            WHERE rsvp_id = ?
          `).bind(name, guest.rsvp_id)
        );
      }

      // Save meal choices for attending guests
      if (attendance === "accepted") {

        const starter = Number(body.starter_id);
        const main = Number(body.main_id);
        const dessert = Number(body.dessert_id);
        const wine = body.wine_preference;
        const dietary = clean(
          body.dietary_requirements, 2000
        );

        if (![starter, main, dessert].every(
          id => Number.isSafeInteger(id) && id > 0
        ) || !["red", "white", "either"].includes(wine)) {
          return reply({
            success: false,
            message: "Please complete all meal and wine choices."
          }, 400);
        }

        const menu = await env.DB.prepare(`
          SELECT menu_option_id, course
          FROM menu_options
          WHERE is_active = 1
          AND menu_type IN ('adult', 'both')
          AND menu_option_id IN (?, ?, ?)
        `).bind(starter, main, dessert).all();

        const valid = [
          [starter, "starter"],
          [main, "main"],
          [dessert, "dessert"]
        ].every(([id, course]) =>
          menu.results.some(m =>
            m.menu_option_id === id &&
            m.course === course
          )
        );

        if (!valid) {
          return reply({
            success: false,
            message: "Invalid menu selection."
          }, 400);
        }

        statements.push(
          env.DB.prepare(`
            INSERT INTO meal_choices (
              guest_id,
              starter_id,
              main_id,
              dessert_id,
              dietary_requirements,
              wine_preference
            )
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(guest_id) DO UPDATE SET
              starter_id = excluded.starter_id,
              main_id = excluded.main_id,
              dessert_id = excluded.dessert_id,
              dietary_requirements =
                excluded.dietary_requirements,
              wine_preference =
                excluded.wine_preference
          `).bind(
            guestId,
            starter,
            main,
            dessert,
            dietary,
            wine
          )
        );

      } else {

        // Remove meal choices for non-attending guests
        statements.push(
          env.DB.prepare(`
            DELETE FROM meal_choices
            WHERE guest_id = ?
          `).bind(guestId)
        );
      }

      statements.push(
        env.DB.prepare(`
          UPDATE rsvps
          SET updated_at = CURRENT_TIMESTAMP
          WHERE rsvp_id = ?
        `).bind(guest.rsvp_id)
      );

      // Apply all changes together
      await env.DB.batch(statements);

      return reply({
        success: true,
        message: "Guest details updated successfully."
      });
    }

    // EDIT RSVP CONTACT DETAILS AND SONG REQUESTS
    if (body?.action === "update_rsvp") {

      const rsvpId = Number(body.rsvp_id);
      const email = clean(body.email, 254);
      const phone = clean(body.phone, 40);
      const songs = clean(body.song_requests, 4000);

      if (!Number.isSafeInteger(rsvpId) ||
          rsvpId < 1 ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          !phone) {
        return reply({
          success: false,
          message: "Please enter valid contact details."
        }, 400);
      }

      const result = await env.DB.prepare(`
        UPDATE rsvps
        SET
          email = ?,
          phone = ?,
          song_requests = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE rsvp_id = ?
      `).bind(
        email,
        phone,
        songs,
        rsvpId
      ).run();

      if (!result.meta.changes) {
        return reply({
          success: false,
          message: "RSVP not found."
        }, 404);
      }

      return reply({
        success: true,
        message: "RSVP details updated successfully."
      });
    }

    return reply({
      success: false,
      message: "Unknown action."
    }, 400);

  } catch (error) {
    console.error("Admin update failed", error);

    return reply({
      success: false,
      message: "Unable to save changes."
    }, 500);
  }
}

// Prevent updates through ordinary browser links
export async function onRequestGet() {
  return reply({
    success: false,
    message: "POST request required."
  }, 405);
}
