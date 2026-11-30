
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

export async function onRequestGet({ request, env }) {

  // Protect all guest information
  if (!(await isAdminAuthenticated(request, env))) {
    return reply({
      success: false,
      message: "Administrator login required."
    }, 401);
  }

  if (!env.DB) {
    return reply({
      success: false,
      message: "Database connection unavailable."
    }, 503);
  }

  try {

    // Retrieve RSVP submissions
    const rsvps = await env.DB.prepare(`
      SELECT
        r.rsvp_id,
        lead_guest_name,
        email,
        phone,
        song_requests,
        r.submitted_at,
        r.updated_at,
        i.response_received_at
      FROM rsvps r LEFT JOIN invitations i ON i.rsvp_id=r.rsvp_id
      ORDER BY submitted_at DESC
    `).all();

    // Retrieve guests and their individual choices
    const guests = await env.DB.prepare(`
      SELECT
        g.guest_id,
        g.rsvp_id,
        g.full_name,
        g.is_lead_guest,
        g.attendance,
        r.lead_guest_name,
        r.email,
        r.phone,
        r.submitted_at,
        mc.starter_id,
        mc.main_id,
        mc.dessert_id,
        s.dish_name AS starter,
        m.dish_name AS main,
        d.dish_name AS dessert,
        mc.dietary_requirements,
        mc.wine_preference
      FROM guests g
      JOIN rsvps r
        ON g.rsvp_id = r.rsvp_id
      LEFT JOIN meal_choices mc
        ON g.guest_id = mc.guest_id
      LEFT JOIN menu_options s
        ON mc.starter_id = s.menu_option_id
      LEFT JOIN menu_options m
        ON mc.main_id = m.menu_option_id
      LEFT JOIN menu_options d
        ON mc.dessert_id = d.menu_option_id
      ORDER BY g.rsvp_id, g.is_lead_guest DESC, g.guest_id
    `).all();

    // Retrieve available menu options
    const menu = await env.DB.prepare(`
      SELECT *
      FROM menu_options
      WHERE is_active = 1
      ORDER BY
        CASE course
          WHEN 'starter' THEN 1
          WHEN 'main' THEN 2
          WHEN 'dessert' THEN 3
        END,
        display_order
    `).all();

    const guestList = guests.results;

    const attending = guestList.filter(
      g => g.attendance === "accepted"
    );

    const declined = guestList.filter(
      g => g.attendance === "declined"
    );

    const pending = guestList.filter(
      g => g.attendance === "pending"
    );

    // Calculate meal totals
    const mealTotals = menu.results.map(option => ({
      id: option.menu_option_id,
      course: option.course,
      dish: option.dish_name,
      count: attending.filter(
        g => g[option.course + "_id"] === option.menu_option_id
      ).length
    }));

    // Calculate wine preferences
    const wineTotals = {
      red: attending.filter(
        g => g.wine_preference === "red"
      ).length,
      white: attending.filter(
        g => g.wine_preference === "white"
      ).length,
      either: attending.filter(
        g => g.wine_preference === "either"
      ).length
    };

    // Retrieve dietary requirements
    const dietary = attending
      .filter(g => g.dietary_requirements?.trim())
      .map(g => ({
        guest_id: g.guest_id,
        name: g.full_name,
        requirements: g.dietary_requirements
      }));

    // Retrieve song requests
    const songs = rsvps.results
      .filter(r => r.song_requests?.trim())
      .map(r => ({
        rsvp_id: r.rsvp_id,
        requested_by: r.lead_guest_name,
        songs: r.song_requests
      }));

    return reply({
      success: true,
      summary: {
        rsvps: rsvps.results.filter(r => r.response_received_at).length,
        groups: rsvps.results.length,
        guests: guestList.length,
        attending: attending.length,
        declined: declined.length,
        pending: pending.length
      },
      rsvps: rsvps.results,
      guests: guestList,
      menu: menu.results,
      meals: mealTotals,
      wine: wineTotals,
      dietary,
      songs
    });

  } catch (error) {
    console.error("Admin database error", error);

    return reply({
      success: false,
      message: "Unable to retrieve wedding data."
    }, 500);
  }
}
