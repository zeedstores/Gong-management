
import { createClient } from "npm:@supabase/supabase-js@2"

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

async function createSignature(
  body: string,
  secret: string,
): Promise<string> {
  const encoder = new TextEncoder()

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  )

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(body),
  )

  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
}

function secureCompare(a: string, b: string): boolean {
  if (a.length !== b.length) return false

  let result = 0

  for (let i = 0; i < a.length; i++) {
    result |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }

  return result === 0
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405)
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")
    const supabaseKey =
      Deno.env.get("SUPABASE_SECRET_KEY") ||
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
    const paystackSecret = Deno.env.get("PAYSTACK_SECRET_KEY")

    if (!supabaseUrl || !supabaseKey || !paystackSecret) {
      console.error("Webhook environment variables are missing.")
      return jsonResponse({ error: "Server configuration error." }, 500)
    }

    // Verify Paystack's signature against the untouched request body.
    const rawBody = await req.text()
    const signature = req.headers.get("x-paystack-signature")

    if (!signature) {
      return jsonResponse({ error: "Missing signature." }, 401)
    }

    const expectedSignature = await createSignature(
      rawBody,
      paystackSecret,
    )

    if (!secureCompare(signature.toLowerCase(), expectedSignature)) {
      console.error("Invalid Paystack webhook signature.")
      return jsonResponse({ error: "Invalid signature." }, 401)
    }

    const event = JSON.parse(rawBody)
    const data = event.data

    if (!data?.reference) {
      return jsonResponse({ received: true })
    }

    const supabase = createClient(supabaseUrl, supabaseKey)

    // Handle rejected bank transfers.
    if (event.event === "bank.transfer.rejected") {
      const { error } = await supabase
        .from("product_orders")
        .update({
          payment_status: "failed",
          updated_at: new Date().toISOString(),
        })
        .eq("payment_reference", data.reference)
        .eq("payment_status", "pending")

      if (error) {
        console.error("Failed to update rejected payment:", error)
        return jsonResponse({ error: "Database update failed." }, 500)
      }

      return jsonResponse({ received: true })
    }

    // Ignore events that are not successful charges.
    if (event.event !== "charge.success") {
      return jsonResponse({ received: true })
    }

    const { data: order, error: orderError } = await supabase
      .from("product_orders")
      .select(
        "id, amount, currency, payment_status, payment_reference",
      )
      .eq("payment_reference", data.reference)
      .maybeSingle()

    if (orderError) {
      console.error("Order lookup failed:", orderError)
      return jsonResponse({ error: "Order lookup failed." }, 500)
    }

    if (!order) {
      console.error("No shop order found for reference:", data.reference)
      return jsonResponse({ received: true })
    }

    // Ignore duplicate notifications for already-paid orders.
    if (order.payment_status === "paid") {
      return jsonResponse({ received: true })
    }

    const expectedAmount = Math.round(Number(order.amount) * 100)
    const receivedAmount = Number(data.amount)

    // Validate transaction status, exact amount and currency.
    if (
      data.status !== "success" ||
      receivedAmount !== expectedAmount ||
      data.currency !== order.currency
    ) {
      console.error("Payment verification mismatch:", {
        reference: data.reference,
        expectedAmount,
        receivedAmount,
        expectedCurrency: order.currency,
        receivedCurrency: data.currency,
        status: data.status,
      })

      return jsonResponse({ received: true })
    }

    // Mark the shop order as paid.
    const { error: updateError } = await supabase
      .from("product_orders")
      .update({
        payment_status: "paid",
        updated_at: new Date().toISOString(),
      })
      .eq("id", order.id)
      .eq("payment_status", "pending")

    if (updateError) {
      console.error("Order payment update failed:", updateError)
      return jsonResponse({ error: "Payment update failed." }, 500)
    }

    console.log("Shop payment confirmed:", data.reference)

    return jsonResponse({ received: true })
  } catch (error) {
    console.error("Paystack webhook error:", error)
    return jsonResponse({ error: "Webhook processing failed." }, 500)
  }
})
