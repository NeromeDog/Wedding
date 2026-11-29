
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

  try {

    const action = body?.action;

    if (!["create_rsvp", "add_guest"].includes(action)) {
      return reply({
        success: false,
        message: "Unknown action."
      }, 400);
    }

    const creating = action === "create_rsvp";

    const guests = creating
      ? body.guests
      : [body.guest];

    if (!Array.isArray(guests) ||
        guests.length < 1 ||
        guests.length > 4) {
      return reply({
        success: false,
        message: "Please enter between one and four guests."
      }, 400);
    }

    const menu = await env.DB.prepare(`
      SELECT menu_option_id, course
      FROM menu_options
      WHERE is_active = 1
      AND menu_type IN ('adult', 'both')
    `).all();

    const validated = [];

    for (const guest of guests) {

      const name = clean(guest?.full_name);
      const attendance = guest?.attendance;

      if (!name ||
          !["accepted", "declined", "pending"]
            .includes(attendance)) {
        return reply({
          success: false,
          message: "Please complete each guest's name and attendance."
        }, 400);
      }

      const entry = {
        full_name: name,
        attendance,
        dietary_requirements:
          clean(guest.dietary_requirements, 2000)
      };

      if (attendance === "accepted") {

        entry.starter_id = Number(guest.starter_id);
        entry.main_id = Number(guest.main_id);
        entry.dessert_id = Number(guest.dessert_id);
        entry.wine_preference = guest.wine_preference;

        const choices = [
          [entry.starter_id, "starter"],
          [entry.main_id, "main"],
          [entry.dessert_id, "dessert"]
        ];

        const validMeals = choices.every(
          ([id, course]) =>
            validId(id) &&
            menu.results.some(
              m => m.menu_option_id === id &&
                   m.course === course
            )
        );

        if (!validMeals ||
            !["red", "white", "either"]
              .includes(entry.wine_preference)) {
          return reply({
            success: false,
            message: `Please complete all meal and wine choices for ${name}.`
          }, 400);
        }
      }

      validated.push(entry);
    }

    // Check for possible duplicate names

    const names = validated.map(
      g => g.full_name.toLowerCase()
    );

    if (new Set(names).size !== names.length) {
      return reply({
        success: false,
        message: "The same guest name has been entered more than once."
      }, 400);
    }

    if (body.allow_duplicate !== true) {

      const duplicates = [];

      for (const guest of validated) {

        const existing = await env.DB.prepare(`
          SELECT guest_id, full_name
          FROM guests
          WHERE LOWER(TRIM(full_name)) = LOWER(?)
        `).bind(guest.full_name).all();

        duplicates.push(...existing.results);
      }

      if (duplicates.length) {
        return reply({
          success: false,
          code: "POSSIBLE_DUPLICATE",
          message: "A guest with this name already exists.",
          duplicates
        }, 409);
      }
    }

    const statements = [];

    let rsvpId = null;

    if (creating) {

      const email = clean(body.email, 254);
      const phone = clean(body.phone, 40);
      const songs = clean(body.song_requests, 4000);

      if (email &&
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return reply({
          success: false,
          message: "Please enter a valid email address."
        }, 400);
      }

      // Empty contact details are permitted for
      // manually entered invitations.

      statements.push(
        env.DB.prepare(`
          INSERT INTO rsvps (
            lead_guest_name,
            email,
            phone,
            song_requests
          )
          VALUES (?, ?, ?, ?)
        `).bind(
          validated[0].full_name,
          email,
          phone,
          songs
        )
      );

    } else {

      rsvpId = Number(body.rsvp_id);

      if (!validId(rsvpId)) {
        return reply({
          success: false,
          message: "Please select a valid RSVP."
        }, 400);
      }

      const existing = await env.DB.prepare(`
        SELECT rsvp_id
        FROM rsvps
        WHERE rsvp_id = ?
      `).bind(rsvpId).first();

      if (!existing) {
        return reply({
          success: false,
          message: "RSVP not found."
        }, 404);
      }

      const count = await env.DB.prepare(`
        SELECT COUNT(*) AS total
        FROM guests
        WHERE rsvp_id = ?
      `).bind(rsvpId).first();

      if (count.total >= 4) {
        return reply({
          success: false,
          message: "This RSVP already contains four guests."
        }, 409);
      }
    }

    // All inserts run together in one D1 batch.
    // last_insert_rowid() identifies the preceding
    // insert within the same database connection.

    for (let i = 0; i < validated.length; i++) {

      const guest = validated[i];

      if (creating && i === 0) {

        statements.push(
          env.DB.prepare(`
            INSERT INTO guests (
              rsvp_id,
              full_name,
              is_lead_guest,
              attendance,
              is_child
            )
            VALUES (
              last_insert_rowid(), ?, 1, ?, 0
            )
          `).bind(
            guest.full_name,
            guest.attendance
          )
        );

      } else if (creating) {

        statements.push(
          env.DB.prepare(`
            INSERT INTO guests (
              rsvp_id,
              full_name,
              is_lead_guest,
              attendance,
              is_child
            )
            VALUES (
              (
                SELECT rsvp_id FROM rsvps
                ORDER BY rsvp_id DESC LIMIT 1
              ),
              ?, 0, ?, 0
            )
          `).bind(
            guest.full_name,
            guest.attendance
          )
        );

      } else {

        statements.push(
          env.DB.prepare(`
            INSERT INTO guests (
              rsvp_id,
              full_name,
              is_lead_guest,
              attendance,
              is_child
            )
            VALUES (?, ?, 0, ?, 0)
          `).bind(
            rsvpId,
            guest.full_name,
            guest.attendance
          )
        );
      }

      if (guest.attendance === "accepted") {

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
            VALUES (
              last_insert_rowid(), ?, ?, ?, ?, ?
            )
          `).bind(
            guest.starter_id,
            guest.main_id,
            guest.dessert_id,
            guest.dietary_requirements,
            guest.wine_preference
          )
        );
      }
    }

    if (!creating) {

      statements.push(
        env.DB.prepare(`
          UPDATE rsvps
          SET updated_at = CURRENT_TIMESTAMP
          WHERE rsvp_id = ?
        `).bind(rsvpId)
      );
    }

    await env.DB.batch(statements);

    return reply({
      success: true,
      message: creating
        ? "New RSVP created successfully."
        : "Guest added successfully."
    });

  } catch (error) {

    console.error("Admin add failed", error);

    return reply({
      success: false,
      message: "Unable to add guest or RSVP."
    }, 500);
  }
}

export async function onRequestGet() {
  return reply({
    success: false,
    message: "POST request required."
  }, 405);
}
