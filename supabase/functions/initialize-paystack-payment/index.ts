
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
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  })

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders })
  }

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405)
  }

  try {
    const { productId, customer } = await req.json()

    if (
      typeof productId !== "string" ||
      !productId ||
      typeof customer?.name !== "string" ||
      !customer.name.trim() ||
      typeof customer?.email !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email.trim())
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

    if (!supabaseUrl || !supabaseKey) {
      console.error("Supabase server credentials are missing.")
      return jsonResponse({ error: "Payment service is not configured." }, 500)
    }

    if (!paystackSecret) {
      return jsonResponse(
        { error: "Paystack payment credentials are not configured yet." },
        503,
      )
    }

    const supabase = createClient(supabaseUrl, supabaseKey)

    const { data: product, error: productError } = await supabase
      .from("products")
      .select("id, name, price, availability")
      .eq("id", productId)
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

    const reference = `GONG-${crypto.randomUUID()}`

    const paystackResponse = await fetch(
      "https://api.paystack.co/transaction/initialize",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackSecret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: customer.email.trim().toLowerCase(),
          amount,
          currency: "GHS",
          reference,
          metadata: {
            product_id: product.id,
            product_name: product.name,
            customer_name: customer.name.trim(),
            customer_phone:
              typeof customer.phone === "string"
                ? customer.phone.trim()
                : "",
          },
        }),
      },
    )

    const result = await paystackResponse.json()

    if (!paystackResponse.ok || !result.status) {
      console.error("Paystack initialization rejected:", result.message)
      return jsonResponse(
        { error: "Paystack could not initialize this payment." },
        502,
      )
    }

    return jsonResponse({
      authorization_url: result.data.authorization_url,
      reference: result.data.reference,
    })
  } catch (error) {
    console.error("Payment initialization error:", error)

    return jsonResponse(
      { error: "Payment initialization failed. Please try again." },
      500,
    )
  }
})
