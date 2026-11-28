export async function onRequestGet(context) {
    try {
        await context.env.DB
            .prepare("SELECT 1 AS connected")
            .first();

        return Response.json({
            success: true,
            message: "Wedding database connected successfully!"
        });
    } catch (error) {
        return Response.json({
            success: false,
            message: "Database connection failed."
        }, { status: 500 });
    }
}
