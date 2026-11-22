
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

    // Retrieve the authoritative product price.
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

    // Generate a unique reference for this purchase.
    const reference = `GONG-${crypto.randomUUID()}`

    // Create the pending shop order before requesting payment.
    const { data: order, error: orderError } = await supabase
      .from("product_orders")
      .insert({
        product_id: String(product.id),
        product_name: product.name,
        customer_name: customer.name.trim(),
        customer_email: customer.email.trim().toLowerCase(),
        customer_phone: customer.phone.trim(),
        amount: price,
        currency: "GHS",
        payment_method: "bank_transfer",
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

    // Ask Paystack to create a temporary account for this transaction.
    const expiry = new Date(Date.now() + 30 * 60 * 1000).toISOString()

    const paystackResponse = await fetch(
      "https://api.paystack.co/charge",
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
          bank_transfer: {
            account_expires_at: expiry,
          },
          metadata: {
            order_id: order.id,
            product_id: product.id,
            product_name: product.name,
            customer_name: customer.name.trim(),
            customer_phone: customer.phone.trim(),
          },
        }),
      },
    )

    const result = await paystackResponse.json()

    if (
      !paystackResponse.ok ||
      !result.status ||
      !result.data?.account_number
    ) {
      console.error("Paystack transfer initialization failed:", result)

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
            "Paystack could not generate bank transfer details.",
        },
        502,
      )
    }

    const transfer = result.data

    // Save the temporary account details against the order.
    const { error: updateError } = await supabase
      .from("product_orders")
      .update({
        transfer_bank: transfer.bank?.name || null,
        transfer_account_name: transfer.account_name || null,
        transfer_account_number: transfer.account_number,
        transfer_expires_at: transfer.account_expires_at || expiry,
        updated_at: new Date().toISOString(),
      })
      .eq("id", order.id)

    if (updateError) {
      console.error("Saving transfer details failed:", updateError)

      return jsonResponse(
        {
          error:
            "Transfer account was generated, but we could not save its details. Please contact support before making a transfer.",
        },
        500,
      )
    }

    return jsonResponse({
      success: true,
      order_id: order.id,
      reference: transfer.reference,
      amount: price,
      currency: "GHS",
      bank_name: transfer.bank?.name || null,
      account_name: transfer.account_name || null,
      account_number: transfer.account_number,
      expires_at: transfer.account_expires_at || expiry,
      status: transfer.status,
      message:
        transfer.display_text ||
        "Transfer the exact amount to the account provided.",
    })
  } catch (error) {
    console.error("Bank transfer initialization error:", error)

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
      { error: "Unable to initialize bank transfer. Please try again." },
      500,
    )
  }
})
