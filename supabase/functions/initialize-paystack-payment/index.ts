
import { createClient } from "npm:@supabase/supabase-js@2"

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
    },
  })

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders })
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405)
  }

  let supabase: ReturnType<typeof createClient> | null = null
  let orderId: string | null = null

  try {
    const { productId, customer } = await req.json()

    if (
      typeof productId !== "string" ||
      !productId.trim() ||
      typeof customer?.name !== "string" ||
      !customer.name.trim() ||
      typeof customer?.email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim()) ||
      typeof customer?.phone !== "string" ||
      !customer.phone.trim()
    ) {
      return jsonResponse(
        { error: "Valid product and customer details are required." },
        400,
      )
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")
    const supabaseKey =
      Deno.env.get("SUPABASE_SECRET_KEY") ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
    const paystackSecret = Deno.env.get("PAYSTACK_SECRET_KEY")

    if (!supabaseUrl || !supabaseKey || !paystackSecret) {
      console.error("Payment environment variables are missing.")
      return jsonResponse(
        { error: "Payment service is not configured." },
        500,
      )
    }

    supabase = createClient(supabaseUrl, supabaseKey)

    // Always retrieve the actual product price from the database.
    const { data: product, error: productError } = await supabase
      .from("products")
      .select("id, name, price, availability")
      .eq("id", productId.trim())
      .neq("availability", "Draft")
      .maybeSingle()

    if (productError) {
      console.error("Product lookup failed:", productError)
      return jsonResponse({ error: "Unable to retrieve product." }, 500)
    }

    if (!product) {
      return jsonResponse(
        { error: "Product not found or unavailable." },
        404,
      )
    }

    const price = Number(product.price)
    const amount = Math.round(price * 100)

    if (!Number.isFinite(price) || price <= 0 || amount <= 0) {
      return jsonResponse({ error: "Invalid product price." }, 400)
    }

    const customerName = customer.name.trim()
    const customerEmail = customer.email.trim().toLowerCase()
    const customerPhone = customer.phone.trim()
    const reference = `GONG-${crypto.randomUUID()}`

    // Create the pending shop order before initializing payment.
    const { data: order, error: orderError } = await supabase
      .from("product_orders")
      .insert({
        product_id: String(product.id),
        product_name: product.name,
        customer_name: customerName,
        customer_email: customerEmail,
        customer_phone: customerPhone,
        amount: price,
        currency: "GHS",
        payment_method: "card",
        payment_reference: reference,
        payment_status: "pending",
      })
      .select("id")
      .single()

    if (orderError || !order) {
      console.error("Shop order creation failed:", orderError)
      return jsonResponse(
        { error: "Unable to create your order. Please try again." },
        500,
      )
    }

    orderId = order.id

    // Initialize the transaction securely on the server.
    const paystackResponse = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackSecret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: customerEmail,
          amount,
          currency: "GHS",
          reference,
          metadata: {
            order_id: order.id,
            product_id: product.id,
            product_name: product.name,
            customer_name: customerName,
            customer_phone: customerPhone,
          },
        }),
      },
    )

    const result = await paystackResponse.json()

    if (
      !paystackResponse.ok ||
      !result.status ||
      !result.data?.access_code ||
      !result.data?.reference
    ) {
      console.error("Paystack initialization failed:", result.message)

      await supabase
        .from("product_orders")
        .update({
          payment_status: "failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.id)

      return jsonResponse(
        {
          error:
            result.message ||
            "Paystack could not initialize this payment.",
        },
        502,
      )
    }

    return jsonResponse({
      success: true,
      order_id: order.id,
      access_code: result.data.access_code,
      reference: result.data.reference,
      amount: price,
      currency: "GHS",
    })
  } catch (error) {
    console.error("Payment initialization error:", error)

    if (supabase && orderId) {
      await supabase
        .from("product_orders")
        .update({
          payment_status: "failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId)
    }

    return jsonResponse(
      { error: "Payment initialization failed. Please try again." },
      500,
    )
  }
})
