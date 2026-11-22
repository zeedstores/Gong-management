
import { useEffect, useState, type FormEvent } from "react"
import { useParams, Link } from "react-router"
import { supabase } from "../../lib/supabase"

declare global {
  interface Window {
    PaystackPop?: new () => {
      resumeTransaction: (accessCode: string) => void
    }
  }
}

type Product = {
  id: string
  name: string
  description: string | null
  price: number
  image_url: string | null
  availability: string
}

type PaymentMethod = "paystack" | "direct_bank"
type DirectBankOption = "bank_transfer" | "card"

type TransferDetails = {
  order_id: string
  reference: string
  amount: number
  currency: string
  bank_name: string | null
  account_name: string | null
  account_number: string
  expires_at: string
  message?: string
}

const PAYSTACK_LINK = "https://paystack.shop/pay/z44irmmv-s"
const PAYSTACK_SCRIPT = "https://js.paystack.co/v2/inline.js"

const formatAmount = (amount: number) =>
  `GHS ${Number(amount).toLocaleString("en-GH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

async function loadPaystackPopup() {
  if (window.PaystackPop) return

  await new Promise<void>((resolve, reject) => {
    const existingScript = document.querySelector(
      `script[src="${PAYSTACK_SCRIPT}"]`,
    )

    if (existingScript) {
      existingScript.addEventListener("load", () => resolve(), { once: true })
      existingScript.addEventListener(
        "error",
        () => reject(new Error("Unable to load Paystack.")),
        { once: true },
      )

      if (window.PaystackPop) resolve()
      return
    }

    const script = document.createElement("script")
    script.src = PAYSTACK_SCRIPT
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => reject(new Error("Unable to load Paystack."))
    document.body.appendChild(script)
  })

  if (!window.PaystackPop) {
    throw new Error("Paystack popup could not be initialized.")
  }
}

export default function CheckoutPage() {
  const { productId } = useParams()

  const [product, setProduct] = useState<Product | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")

  const [paymentMethod, setPaymentMethod] =
    useState<PaymentMethod>("paystack")

  const [directBankOption, setDirectBankOption] =
    useState<DirectBankOption>("bank_transfer")

  const [customer, setCustomer] = useState({
    name: "",
    email: "",
    phone: "",
  })

  const [notice, setNotice] = useState("")
  const [paymentLoading, setPaymentLoading] = useState(false)
  const [transferDetails, setTransferDetails] =
    useState<TransferDetails | null>(null)
  const [transferModalOpen, setTransferModalOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const fetchProduct = async () => {
      if (!productId) {
        setError("Product not found.")
        setLoading(false)
        return
      }

      const { data, error } = await supabase
        .from("products")
        .select("id, name, description, price, image_url, availability")
        .eq("id", productId)
        .neq("availability", "Draft")
        .maybeSingle()

      if (error || !data) {
        setError("We couldn't find this product.")
      } else {
        setProduct(data)
      }

      setLoading(false)
    }

    fetchProduct()
  }, [productId])

  const updateCustomer = (field: keyof typeof customer, value: string) => {
    setCustomer((previous) => ({
      ...previous,
      [field]: value,
    }))
  }

  const getFunctionError = async (error: unknown) => {
    let message =
      error instanceof Error ? error.message : "Something went wrong."

    const responseContext = (error as { context?: Response })?.context

    if (responseContext instanceof Response) {
      try {
        const body = await responseContext.clone().json()
        if (body?.error) message = body.error
      } catch {
        // Keep original message.
      }
    }

    return message
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setNotice("")

    if (!product) {
      setNotice("Product information is unavailable. Please try again.")
      return
    }

    const customerDetails = {
      name: customer.name.trim(),
      email: customer.email.trim().toLowerCase(),
      phone: customer.phone.trim(),
    }

    if (
      !customerDetails.name ||
      !customerDetails.email ||
      !customerDetails.phone
    ) {
      setNotice("Please complete all your customer details.")
      return
    }

    if (paymentMethod === "paystack") {
      window.open(PAYSTACK_LINK, "_blank", "noopener,noreferrer")

      setNotice(
        `Enter the exact amount of ${formatAmount(Number(product.price))} on the Paystack page.`,
      )
      return
    }

    setPaymentLoading(true)

    try {
      if (directBankOption === "bank_transfer") {
        const { data, error } = await supabase.functions.invoke(
          "initialize-bank-transfer",
          {
            body: {
              productId: product.id,
              customer: customerDetails,
            },
          },
        )

        if (error) throw new Error(await getFunctionError(error))

        if (!data?.success || !data?.account_number || !data?.reference) {
          throw new Error(
            data?.error || "Unable to generate your transfer account.",
          )
        }

        setTransferDetails(data as TransferDetails)
        setTransferModalOpen(true)
        return
      }

      const { data, error } = await supabase.functions.invoke(
        "initialize-paystack-payment",
        {
          body: {
            productId: product.id,
            customer: customerDetails,
          },
        },
      )

      if (error) throw new Error(await getFunctionError(error))

      if (!data?.access_code) {
        throw new Error(
          data?.error ||
            "The payment service did not return an access code. The payment function needs to be updated for Paystack Popup.",
        )
      }

      await loadPaystackPopup()

      const popup = new window.PaystackPop!()
      popup.resumeTransaction(data.access_code)
    } catch (error) {
      console.error("Checkout payment error:", error)

      setNotice(
        error instanceof Error
          ? error.message
          : "Unable to start payment. Please try again.",
      )
    } finally {
      setPaymentLoading(false)
    }
  }

  const copyAccountNumber = async () => {
    if (!transferDetails?.account_number) return

    try {
      await navigator.clipboard.writeText(transferDetails.account_number)
      setCopied(true)
    } catch {
      setNotice("Unable to copy the account number. Please copy it manually.")
    }
  }

  const closeTransferModal = () => {
    setTransferModalOpen(false)
    setCopied(false)
  }

  if (loading) {
    return (
      <main className="min-h-screen bg-[#f5f3ed] px-5 py-24 text-center">
        <p className="font-medium text-gray-600">Loading checkout...</p>
      </main>
    )
  }

  if (error || !product) {
    return (
      <main className="min-h-screen bg-[#f5f3ed] px-5 py-24 text-center">
        <h1 className="text-2xl font-bold">
          {error || "Product unavailable"}
        </h1>
        <Link
          to="/shop"
          className="mt-6 inline-block font-semibold underline"
        >
          Return to Store
        </Link>
      </main>
    )
  }

  return (
    <main className="min-h-screen bg-[#f5f3ed] px-4 py-8 md:px-6 md:py-12">
      <div className="mx-auto max-w-6xl">
        <Link
          to="/shop"
          className="mb-7 inline-flex items-center gap-2 text-sm font-semibold text-gray-600 transition hover:text-black"
        >
          <span aria-hidden="true">←</span>
          Continue shopping
        </Link>

        <div className="mb-8">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-[#a77c20]">
            Gong Managements Store
          </p>
          <h1 className="mt-2 text-3xl font-black tracking-tight text-gray-950 md:text-4xl">
            Checkout
          </h1>
          <p className="mt-2 text-sm text-gray-600">
            Review your order and choose how you want to pay.
          </p>
        </div>

        <div className="grid items-start gap-6 lg:grid-cols-[1fr_380px]">
          <form onSubmit={handleSubmit} className="min-w-0 space-y-6">
            <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm md:p-7">
              <div className="mb-5 flex items-center gap-3">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black text-sm font-bold text-white">
                  1
                </span>
                <div>
                  <h2 className="font-bold text-gray-950">
                    Customer information
                  </h2>
                  <p className="text-xs text-gray-500">
                    Enter the details for this order.
                  </p>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block sm:col-span-2">
                  <span className="mb-1.5 block text-sm font-semibold text-gray-700">
                    Full name
                  </span>
                  <input
                    required
                    type="text"
                    autoComplete="name"
                    placeholder="Enter your full name"
                    value={customer.name}
                    onChange={(e) => updateCustomer("name", e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-4 py-3 text-sm outline-none transition focus:border-black focus:ring-1 focus:ring-black"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-sm font-semibold text-gray-700">
                    Email address
                  </span>
                  <input
                    required
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={customer.email}
                    onChange={(e) => updateCustomer("email", e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-4 py-3 text-sm outline-none transition focus:border-black focus:ring-1 focus:ring-black"
                  />
                </label>

                <label className="block">
                  <span className="mb-1.5 block text-sm font-semibold text-gray-700">
                    Phone number
                  </span>
                  <input
                    required
                    type="tel"
                    autoComplete="tel"
                    placeholder="Enter phone number"
                    value={customer.phone}
                    onChange={(e) => updateCustomer("phone", e.target.value)}
                    className="w-full rounded-lg border border-gray-300 px-4 py-3 text-sm outline-none transition focus:border-black focus:ring-1 focus:ring-black"
                  />
                </label>
              </div>
            </section>

            <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm md:p-7">
              <div className="mb-5 flex items-center gap-3">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black text-sm font-bold text-white">
                  2
                </span>
                <div>
                  <h2 className="font-bold text-gray-950">Payment method</h2>
                  <p className="text-xs text-gray-500">
                    Select your preferred payment option.
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <label
                  className={`flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition ${
                    paymentMethod === "paystack"
                      ? "border-black bg-gray-50 ring-1 ring-black"
                      : "border-gray-200 hover:border-gray-400"
                  }`}
                >
                  <input
                    type="radio"
                    name="payment"
                    checked={paymentMethod === "paystack"}
                    onChange={() => {
                      setPaymentMethod("paystack")
                      setNotice("")
                    }}
                    className="mt-1 accent-black"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold text-gray-900">
                      Paystack
                    </span>
                    <span className="mt-1 block text-sm text-gray-500">
                      Continue to the existing Paystack payment page.
                    </span>
                  </span>
                  <span className="text-xs font-bold text-gray-500">
                    ONLINE
                  </span>
                </label>

                <div
                  className={`rounded-lg border p-4 transition ${
                    paymentMethod === "direct_bank"
                      ? "border-black bg-gray-50 ring-1 ring-black"
                      : "border-gray-200"
                  }`}
                >
                  <label className="flex cursor-pointer items-start gap-3">
                    <input
                      type="radio"
                      name="payment"
                      checked={paymentMethod === "direct_bank"}
                      onChange={() => {
                        setPaymentMethod("direct_bank")
                        setNotice("")
                      }}
                      className="mt-1 accent-black"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-bold text-gray-900">
                        Direct Bank
                      </span>
                      <span className="mt-1 block text-sm text-gray-500">
                        Pay by bank transfer or card.
                      </span>
                    </span>
                  </label>

                  {paymentMethod === "direct_bank" && (
                    <div className="mt-5 space-y-3 border-t border-gray-200 pt-4 pl-7">
                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${
                          directBankOption === "bank_transfer"
                            ? "border-black bg-white"
                            : "border-gray-200 bg-white"
                        }`}
                      >
                        <input
                          type="radio"
                          name="directBankOption"
                          checked={directBankOption === "bank_transfer"}
                          onChange={() => {
                            setDirectBankOption("bank_transfer")
                            setNotice("")
                          }}
                          className="mt-1 accent-black"
                        />
                        <span>
                          <span className="block text-sm font-bold text-gray-900">
                            Bank Transfer
                          </span>
                          <span className="mt-1 block text-xs leading-5 text-gray-500">
                            Get a temporary account for this exact order and
                            transfer from your banking app.
                          </span>
                        </span>
                      </label>

                      <label
                        className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${
                          directBankOption === "card"
                            ? "border-black bg-white"
                            : "border-gray-200 bg-white"
                        }`}
                      >
                        <input
                          type="radio"
                          name="directBankOption"
                          checked={directBankOption === "card"}
                          onChange={() => {
                            setDirectBankOption("card")
                            setNotice("")
                          }}
                          className="mt-1 accent-black"
                        />
                        <span>
                          <span className="block text-sm font-bold text-gray-900">
                            Pay with Card
                          </span>
                          <span className="mt-1 block text-xs leading-5 text-gray-500">
                            Enter your card details in Paystack's secure popup
                            without leaving Gong.
                          </span>
                        </span>
                      </label>
                    </div>
                  )}
                </div>
              </div>
            </section>

            {notice && (
              <div
                role="alert"
                className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900"
              >
                {notice}
              </div>
            )}

            <button
              type="submit"
              disabled={paymentLoading}
              className="w-full rounded-lg bg-black px-6 py-4 text-sm font-bold uppercase tracking-wider text-white transition hover:bg-[#a77c20] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {paymentLoading
                ? "Preparing payment..."
                : paymentMethod === "paystack"
                  ? "Continue to Paystack"
                  : directBankOption === "card"
                    ? "Continue to Card Payment"
                    : "Continue to Bank Transfer"}
            </button>

            <p className="text-center text-xs leading-5 text-gray-500">
              Your payment is processed through the selected payment
              provider. Gong Managements does not collect or store your
              card details.
            </p>
          </form>

          <aside className="h-fit overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm lg:sticky lg:top-6">
            <div className="border-b border-gray-200 p-5 md:p-6">
              <h2 className="text-lg font-bold text-gray-950">
                Order summary
              </h2>
              <p className="mt-1 text-xs text-gray-500">
                Review your item before payment.
              </p>
            </div>

            <div className="flex gap-4 p-5 md:p-6">
              {product.image_url ? (
                <img
                  src={product.image_url}
                  alt={product.name}
                  className="h-24 w-24 shrink-0 rounded-lg border border-gray-100 bg-gray-50 object-contain p-2"
                />
              ) : (
                <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-xs text-gray-400">
                  No image
                </div>
              )}

              <div className="min-w-0">
                <h3 className="font-bold leading-6 text-gray-950">
                  {product.name}
                </h3>
                <p className="mt-2 text-sm text-gray-500">Quantity: 1</p>
                <p className="mt-2 font-bold text-gray-900">
                  {formatAmount(Number(product.price))}
                </p>
              </div>
            </div>

            {product.description && (
              <div className="px-5 pb-5 md:px-6">
                <p className="line-clamp-3 text-sm leading-6 text-gray-500">
                  {product.description}
                </p>
              </div>
            )}

            <div className="border-t border-gray-200 p-5 md:p-6">
              <div className="flex items-center justify-between text-sm text-gray-600">
                <span>Subtotal</span>
                <span>{formatAmount(Number(product.price))}</span>
              </div>

              <div className="mt-3 flex items-center justify-between text-sm text-gray-600">
                <span>Delivery</span>
                <span>Not included</span>
              </div>

              <div className="mt-5 flex items-center justify-between border-t border-gray-200 pt-5">
                <span className="font-bold text-gray-950">Total</span>
                <span className="text-2xl font-black text-gray-950">
                  {formatAmount(Number(product.price))}
                </span>
              </div>
            </div>

            <div className="border-t border-gray-200 bg-gray-50 p-5 md:p-6">
              <div className="flex items-center gap-2 text-xs font-semibold text-gray-600">
                <span aria-hidden="true">✓</span>
                Secure payment processing
              </div>
              <p className="mt-2 text-xs leading-5 text-gray-500">
                Your order amount is shown in Ghana cedis (GHS). Confirm the
                amount before completing payment.
              </p>
            </div>
          </aside>
        </div>
      </div>

      {/* Bank Transfer Checkout Modal */}
      {transferModalOpen && transferDetails && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#111827]/75 p-3 backdrop-blur-sm sm:p-5"
          onClick={closeTransferModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="transfer-title"
            className="my-auto w-full max-w-4xl overflow-hidden rounded-2xl bg-white shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4 md:px-7">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#171717] text-lg text-white">
                  G
                </div>
                <div>
                  <p className="text-sm font-black tracking-wide text-gray-950">
                    GONG MANAGEMENTS
                  </p>
                  <p className="text-xs text-gray-500">
                    Secure checkout
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={closeTransferModal}
                aria-label="Close transfer details"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-gray-100 text-xl text-gray-600 transition hover:bg-gray-200"
              >
                ×
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 md:p-7">
              <div className="mb-6 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                  <div className="mb-2 inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1 text-xs font-bold text-emerald-700">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                    TRANSFER ACCOUNT GENERATED
                  </div>
                  <h2
                    id="transfer-title"
                    className="text-2xl font-black tracking-tight text-gray-950 md:text-3xl"
                  >
                    Complete your payment
                  </h2>
                  <p className="mt-1 text-sm text-gray-500">
                    Transfer the exact amount to the account below.
                  </p>
                </div>

                <div className="rounded-xl bg-[#fff8e8] px-5 py-3 sm:min-w-[210px]">
                  <p className="text-xs font-bold uppercase tracking-wider text-gray-500">
                    Total to pay
                  </p>
                  <p className="mt-1 text-2xl font-black text-gray-950">
                    {formatAmount(Number(transferDetails.amount))}
                  </p>
                </div>
              </div>

              <div className="grid gap-5 md:grid-cols-2">
                {/* Left Column */}
                <div className="space-y-4">
                  <section className="rounded-xl border border-gray-200 p-4">
                    <div className="mb-3 flex items-center justify-between">
                      <h3 className="text-sm font-bold text-gray-950">
                        Order details
                      </h3>
                      <span className="text-xs text-gray-400">
                        Quantity: 1
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      {product.image_url ? (
                        <img
                          src={product.image_url}
                          alt={product.name}
                          className="h-14 w-14 shrink-0 rounded-lg border border-gray-100 bg-gray-50 object-contain p-1"
                        />
                      ) : (
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-xs text-gray-400">
                          Item
                        </div>
                      )}

                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-gray-900">
                          {product.name}
                        </p>
                        <p className="mt-1 text-xs text-gray-500">
                          {formatAmount(Number(transferDetails.amount))}
                        </p>
                      </div>
                    </div>
                  </section>

                  <section className="rounded-xl border border-gray-200 p-4">
                    <h3 className="mb-3 text-sm font-bold text-gray-950">
                      Customer information
                    </h3>

                    <div className="grid grid-cols-2 gap-x-3 gap-y-3">
                      <div className="col-span-2">
                        <p className="text-xs text-gray-400">Full name</p>
                        <p className="mt-1 break-words text-sm font-semibold text-gray-800">
                          {customer.name}
                        </p>
                      </div>

                      <div className="col-span-2">
                        <p className="text-xs text-gray-400">Email address</p>
                        <p className="mt-1 break-all text-sm font-semibold text-gray-800">
                          {customer.email}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs text-gray-400">Phone number</p>
                        <p className="mt-1 text-sm font-semibold text-gray-800">
                          {customer.phone}
                        </p>
                      </div>
                    </div>
                  </section>
                </div>

                {/* Right Column */}
                <div className="flex flex-col">
                  <section className="flex-1 overflow-hidden rounded-xl border-2 border-[#d8b45c] bg-[#fffdf7]">
                    <div className="flex items-center justify-between border-b border-[#eee4c9] px-4 py-3">
                      <div>
                        <p className="text-xs font-bold uppercase tracking-wider text-[#9b7627]">
                          Transfer to
                        </p>
                        <h3 className="mt-1 text-base font-black text-gray-950">
                          Bank account
                        </h3>
                      </div>
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#f5e9c8] text-lg">
                        <span aria-hidden="true">↗</span>
                      </div>
                    </div>

                    <div className="space-y-4 p-4">
                      <div>
                        <p className="text-xs text-gray-500">Bank name</p>
                        <p className="mt-1 text-sm font-bold text-gray-950">
                          {transferDetails.bank_name ||
                            "Bank details provided by Paystack"}
                        </p>
                      </div>

                      <div>
                        <p className="text-xs text-gray-500">Account name</p>
                        <p className="mt-1 break-words text-sm font-bold text-gray-950">
                          {transferDetails.account_name || "Not provided"}
                        </p>
                      </div>

                      <div className="border-t border-dashed border-[#e6d8b5] pt-3">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-gray-500">
                            Account number
                          </p>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                            Copy to transfer
                          </span>
                        </div>

                        <p className="mt-2 break-all text-2xl font-black tracking-wider text-gray-950">
                          {transferDetails.account_number}
                        </p>

                        <button
                          type="button"
                          onClick={copyAccountNumber}
                          className={`mt-3 flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-bold transition ${
                            copied
                              ? "bg-emerald-600 text-white"
                              : "bg-black text-white hover:bg-[#a77c20]"
                          }`}
                        >
                          <span aria-hidden="true">
                            {copied ? "✓" : "▢"}
                          </span>
                          {copied
                            ? "Account number copied"
                            : "Copy account number"}
                        </button>
                      </div>
                    </div>
                  </section>

                  <div className="mt-3 flex items-start gap-2 rounded-lg bg-blue-50 p-3">
                    <span className="mt-0.5 text-blue-700" aria-hidden="true">
                      ℹ
                    </span>
                    <p className="text-xs leading-5 text-blue-900">
                      Open your banking app, select transfer, and send the
                      exact amount shown above. Payment is confirmed
                      automatically by Paystack.
                    </p>
                  </div>
                </div>
              </div>

              {/* Expiry and Footer */}
              <div className="mt-5 flex flex-col gap-3 border-t border-gray-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="text-xs leading-5 text-gray-500">
                  <p>
                    <span className="font-bold text-amber-700">
                      Temporary account.
                    </span>{" "}
                    Complete your transfer before it expires.
                  </p>
                  {transferDetails.expires_at && (
                    <p className="mt-1">
                      Expires:{" "}
                      <span className="font-semibold text-gray-700">
                        {new Date(
                          transferDetails.expires_at,
                        ).toLocaleString("en-GH")}
                      </span>
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={closeTransferModal}
                  className="w-full rounded-lg bg-black px-8 py-3.5 text-sm font-bold text-white transition hover:bg-[#a77c20] sm:w-auto"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
