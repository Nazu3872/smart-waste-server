/**
 * Seeds demo data: categories, service areas, recycling centers, an operator and a customer,
 * plus a small set of sample requests so every dashboard/chart shows meaningful data.
 *
 * Usage: npm run seed:demo        (safe to re-run; existing records are reused)
 *        npm run seed:demo -- --no-samples
 */
import { hashPassword } from "better-auth/crypto";
import mongoose, { Types } from "mongoose";
import { connectDB, db } from "../config/db.js";
import { env } from "../config/env.js";
import { CategoryModel } from "../models/Category.js";
import { CollectionRequestModel } from "../models/CollectionRequest.js";
import { PaymentModel } from "../models/Payment.js";
import { RecyclingCenterModel } from "../models/RecyclingCenter.js";
import { ServiceAreaModel } from "../models/ServiceArea.js";
import { UserModel } from "../models/User.js";

const DEMO_PASSWORD = "Demo@12345";

const CATEGORIES = [
  {
    name: "Plastic Waste",
    slug: "plastic",
    pricePerKg: 25,
    description:
      "Clean and dry plastic items such as bottles, containers and packaging. We sort and recycle them into reusable plastic flakes and new products.",
    acceptedExamples: ["Plastic bottles", "Shopping bags", "Food containers", "Packaging film", "Detergent bottles"],
  },
  {
    name: "Paper & Cardboard",
    slug: "paper",
    pricePerKg: 18,
    description:
      "Newspapers, office paper, books, magazines and cardboard boxes. Keep them dry and flattened to make recycling easier.",
    acceptedExamples: ["Newspapers", "Cardboard boxes", "Office paper", "Magazines", "Paper packaging"],
  },
  {
    name: "Glass Waste",
    slug: "glass",
    pricePerKg: 12,
    description:
      "Glass bottles and jars of any colour. Rinse them before pickup and wrap broken glass safely in thick paper or a box.",
    acceptedExamples: ["Glass bottles", "Glass jars", "Beverage bottles", "Broken glassware (wrapped)"],
  },
  {
    name: "Metal & Aluminum",
    slug: "metal",
    pricePerKg: 45,
    description:
      "Aluminum cans, tin containers, steel scrap and other recyclable metals. Metals can be recycled again and again without losing quality.",
    acceptedExamples: ["Aluminum cans", "Tin containers", "Steel scrap", "Metal lids", "Old utensils"],
  },
  {
    name: "Organic & Food Waste",
    slug: "organic",
    pricePerKg: 8,
    description:
      "Kitchen scraps, fruit and vegetable peels and garden trimmings. Organic waste is turned into nutrient-rich compost.",
    acceptedExamples: ["Vegetable peels", "Fruit scraps", "Garden leaves", "Tea and coffee grounds", "Food leftovers"],
  },
  {
    name: "E-Waste",
    slug: "ewaste",
    pricePerKg: 60,
    description:
      "Small electronic waste such as cables, chargers and circuit boards. E-waste is handled carefully to recover valuable materials safely.",
    acceptedExamples: ["Chargers & cables", "Circuit boards", "Old keyboards", "Small appliances", "Batteries (separately packed)"],
  },
];

const AREAS = [
  { name: "Dhanmondi", city: "Dhaka", description: "Residential and commercial pickup in Dhanmondi." },
  { name: "Mirpur", city: "Dhaka", description: "Doorstep collection across Mirpur sections." },
  { name: "Uttara", city: "Dhaka", description: "Scheduled pickups for Uttara sectors." },
  { name: "Gulshan", city: "Dhaka", description: "Apartment and office pickups in Gulshan." },
  { name: "Agrabad", city: "Chattogram", description: "Collection service around Agrabad and nearby." },
  { name: "Zindabazar", city: "Sylhet", description: "Collection service around Zindabazar and nearby." },
];

const CENTERS = [
  { name: "Green Leaf Recycling Center", city: "Dhaka", description: "Sorts paper, plastic and glass for local recyclers." },
  { name: "EcoCycle Materials Recovery", city: "Dhaka", description: "Materials recovery facility for plastic and metal." },
  { name: "Chittagong ReClaim Industries", city: "Chattogram", description: "Industrial recycling partner for metal and e-waste." },
  { name: "Sylhet Green Depot", city: "Sylhet", description: "Regional collection and composting depot." },
];

function daysAgo(n: number, hour = 11) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setHours(hour, 0, 0, 0);
  return d;
}

function daysFromNow(n: number) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(0, 0, 0, 0);
  return d;
}

async function ensureUser(input: {
  name: string;
  email: string;
  phoneNumber: string;
  role: "operator" | "customer";
  image?: string | null;
}) {
  const users = db().collection("user");
  const accounts = db().collection("account");
  const email = input.email.toLowerCase();
  const existing = await users.findOne({ email });
  if (existing) {
    console.log(`[seed:demo] user already exists: ${email}`);
    return existing._id as Types.ObjectId;
  }
  const now = new Date();
  const userId = new Types.ObjectId();
  await users.insertOne({
    _id: userId,
    name: input.name,
    email,
    emailVerified: true,
    image: input.image ?? null,
    phoneNumber: input.phoneNumber,
    role: input.role,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const hashed = await hashPassword(DEMO_PASSWORD);
  await accounts.insertOne({
    _id: new Types.ObjectId(),
    accountId: userId.toString(),
    providerId: "credential",
    userId,
    password: hashed,
    createdAt: now,
    updatedAt: now,
  });
  console.log(`[seed:demo] created ${input.role}: ${email}`);
  return userId;
}

async function main() {
  const withSamples = !process.argv.includes("--no-samples");
  await connectDB();

  // ── Categories ────────────────────────────────────────────
  const catBySlug = new Map<string, { _id: Types.ObjectId; name: string; image: string; pricePerKg: number }>();
  for (const c of CATEGORIES) {
    const image = `${env.clientUrl}/categories/${c.slug}.svg`;
    let cat = await CategoryModel.findOne({ name: c.name });
    if (!cat) {
      cat = await CategoryModel.create({
        name: c.name,
        description: c.description,
        image,
        pricePerKg: c.pricePerKg,
        acceptedExamples: c.acceptedExamples,
        isActive: true,
      });
      console.log(`[seed:demo] created category: ${c.name}`);
    }
    catBySlug.set(c.slug, { _id: cat._id as Types.ObjectId, name: cat.name, image: cat.image, pricePerKg: cat.pricePerKg });
  }

  // ── Service areas ─────────────────────────────────────────
  const areaByName = new Map<string, { _id: Types.ObjectId; name: string; city: string }>();
  for (const a of AREAS) {
    let area = await ServiceAreaModel.findOne({ name: a.name, city: a.city });
    if (!area) {
      area = await ServiceAreaModel.create({ ...a, isActive: true });
      console.log(`[seed:demo] created area: ${a.name}, ${a.city}`);
    }
    areaByName.set(a.name, { _id: area._id as Types.ObjectId, name: area.name, city: area.city });
  }

  // ── Recycling centers ─────────────────────────────────────
  const centerByName = new Map<string, { _id: Types.ObjectId; name: string }>();
  for (const c of CENTERS) {
    let center = await RecyclingCenterModel.findOne({ name: c.name });
    if (!center) {
      center = await RecyclingCenterModel.create({ ...c, isActive: true });
      console.log(`[seed:demo] created recycling center: ${c.name}`);
    }
    centerByName.set(c.name, { _id: center._id as Types.ObjectId, name: center.name });
  }

  // ── Users ─────────────────────────────────────────────────
  const operatorId = await ensureUser({
    name: "Rahim Uddin",
    email: "operator@smartwaste.com",
    phoneNumber: "+8801711000001",
    role: "operator",
  });
  await ensureUser({
    name: "Karim Hossain",
    email: "operator2@smartwaste.com",
    phoneNumber: "+8801711000002",
    role: "operator",
  });
  const customerId = await ensureUser({
    name: "Nusrat Jahan",
    email: "customer@smartwaste.com",
    phoneNumber: "+8801811000001",
    role: "customer",
  });
  await ensureUser({
    name: "Tanvir Ahmed",
    email: "customer2@smartwaste.com",
    phoneNumber: "+8801811000002",
    role: "customer",
  });

  // ── Sample requests (only when the collection is empty) ───
  const existingRequests = await CollectionRequestModel.countDocuments({});
  if (withSamples && existingRequests === 0) {
    const plastic = catBySlug.get("plastic")!;
    const paper = catBySlug.get("paper")!;
    const glass = catBySlug.get("glass")!;
    const metal = catBySlug.get("metal")!;
    const organic = catBySlug.get("organic")!;
    const ewaste = catBySlug.get("ewaste")!;
    const dhanmondi = areaByName.get("Dhanmondi")!;
    const uttara = areaByName.get("Uttara")!;
    const mirpur = areaByName.get("Mirpur")!;
    const gulshan = areaByName.get("Gulshan")!;
    const ecoCycle = centerByName.get("EcoCycle Materials Recovery")!;
    const greenLeaf = centerByName.get("Green Leaf Recycling Center")!;

    const item = (
      cat: { _id: Types.ObjectId; name: string; image: string; pricePerKg: number },
      estimatedWeight: number,
      extra: Record<string, unknown> = {}
    ) => ({
      category: cat._id,
      categoryName: cat.name,
      image: cat.image,
      estimatedWeight,
      unitPrice: cat.pricePerKg,
      description: "",
      recycling: { status: "PENDING", notes: "" },
      ...extra,
    });

    const basePickup = (area: { _id: Types.ObjectId; name: string; city: string }, offset: number, address: string) => ({
      address,
      area: area._id,
      areaName: area.name,
      city: area.city,
      preferredDate: daysFromNow(offset),
      preferredTimeSlot: "08:00 AM - 11:00 AM",
      instructions: "",
    });

    // 1. REQUESTED
    await CollectionRequestModel.create({
      requestNumber: "SW-DEMO-0001",
      customer: customerId,
      items: [item(plastic, 3)],
      pickup: basePickup(dhanmondi, 2, "House 12, Road 5, Dhanmondi, Dhaka"),
      status: "REQUESTED",
      paymentStatus: "UNPAID",
      estimatedFee: 75,
      createdAt: daysAgo(0, 9),
      statusHistory: [{ status: "REQUESTED", at: daysAgo(0, 9), by: customerId, note: "Request submitted by customer" }],
    });

    // 2. APPROVED (assigned, awaiting schedule)
    await CollectionRequestModel.create({
      requestNumber: "SW-DEMO-0002",
      customer: customerId,
      items: [item(paper, 4)],
      pickup: basePickup(uttara, 1, "Flat 4B, House 22, Sector 7, Uttara, Dhaka"),
      status: "APPROVED",
      paymentStatus: "UNPAID",
      estimatedFee: 72,
      assignedOperator: operatorId,
      createdAt: daysAgo(1, 10),
      statusHistory: [
        { status: "REQUESTED", at: daysAgo(1, 10), by: customerId, note: "Request submitted by customer" },
        { status: "APPROVED", at: daysAgo(1, 12), by: null, note: "Approved and assigned to Rahim Uddin" },
      ],
    });

    // 3. SCHEDULED
    await CollectionRequestModel.create({
      requestNumber: "SW-DEMO-0003",
      customer: customerId,
      items: [item(glass, 5), item(metal, 2)],
      pickup: basePickup(mirpur, 1, "House 9, Road 3, Mirpur 10, Dhaka"),
      status: "SCHEDULED",
      paymentStatus: "UNPAID",
      estimatedFee: 150,
      assignedOperator: operatorId,
      schedule: { date: daysFromNow(1), timeSlot: "11:00 AM - 02:00 PM", confirmedAt: daysAgo(0, 8) },
      createdAt: daysAgo(2, 14),
      statusHistory: [
        { status: "REQUESTED", at: daysAgo(2, 14), by: customerId, note: "Request submitted by customer" },
        { status: "APPROVED", at: daysAgo(2, 16), by: null, note: "Approved and assigned to Rahim Uddin" },
        { status: "SCHEDULED", at: daysAgo(0, 8), by: operatorId, note: "Pickup scheduled" },
      ],
    });

    // 4. AWAITING_PAYMENT (collected, final fee ready)
    const req4 = await CollectionRequestModel.create({
      requestNumber: "SW-DEMO-0004",
      customer: customerId,
      items: [
        item(organic, 8, { actualWeight: 8.5 }),
        item(paper, 6, { actualWeight: 5.5 }),
      ],
      pickup: basePickup(dhanmondi, -3, "House 45, Road 12, Dhanmondi, Dhaka"),
      status: "AWAITING_PAYMENT",
      paymentStatus: "UNPAID",
      estimatedFee: 172,
      finalFee: 167,
      assignedOperator: operatorId,
      schedule: { date: daysAgo(3, 9), timeSlot: "08:00 AM - 11:00 AM", confirmedAt: daysAgo(5) },
      collection: { date: daysAgo(3, 10), notes: "Collected from doorstep", collectedAt: daysAgo(3, 10), collectedBy: operatorId },
      createdAt: daysAgo(6, 11),
      statusHistory: [
        { status: "REQUESTED", at: daysAgo(6, 11), by: customerId, note: "Request submitted by customer" },
        { status: "APPROVED", at: daysAgo(6, 13), note: "Approved and assigned to Rahim Uddin" },
        { status: "SCHEDULED", at: daysAgo(5, 10), by: operatorId, note: "Pickup scheduled" },
        { status: "COLLECTED", at: daysAgo(3, 10), by: operatorId, note: "Waste collected. Final fee calculated from actual weights: ৳167.00" },
        { status: "AWAITING_PAYMENT", at: daysAgo(3, 11), by: operatorId, note: "Final fee ৳167.00 confirmed and sent to customer for payment" },
      ],
    });

    // 5. PAID (awaiting recycling)
    const req5 = await CollectionRequestModel.create({
      requestNumber: "SW-DEMO-0005",
      customer: customerId,
      items: [item(ewaste, 2, { actualWeight: 2.4 })],
      pickup: basePickup(gulshan, -6, "House 7, Road 11, Gulshan 1, Dhaka"),
      status: "PAID",
      paymentStatus: "PAID",
      estimatedFee: 120,
      finalFee: 144,
      assignedOperator: operatorId,
      schedule: { date: daysAgo(6, 9), timeSlot: "02:00 PM - 05:00 PM", confirmedAt: daysAgo(8) },
      collection: { date: daysAgo(6, 14), notes: "E-waste packed in a box", collectedAt: daysAgo(6, 14), collectedBy: operatorId },
      createdAt: daysAgo(9, 10),
      statusHistory: [
        { status: "REQUESTED", at: daysAgo(9, 10), by: customerId, note: "Request submitted by customer" },
        { status: "APPROVED", at: daysAgo(9, 12), note: "Approved and assigned to Rahim Uddin" },
        { status: "SCHEDULED", at: daysAgo(8, 10), by: operatorId, note: "Pickup scheduled" },
        { status: "COLLECTED", at: daysAgo(6, 14), by: operatorId, note: "Waste collected. Final fee calculated from actual weights: ৳144.00" },
        { status: "AWAITING_PAYMENT", at: daysAgo(6, 15), by: operatorId, note: "Final fee ৳144.00 confirmed and sent to customer for payment" },
        { status: "PAID", at: daysAgo(5, 12), note: "Payment verified via SSLCommerz (DEMO-TXN-0005)" },
      ],
    });
    await PaymentModel.create({
      request: req5._id,
      requestNumber: req5.requestNumber,
      customer: customerId,
      amount: 144,
      transactionId: "DEMO-TXN-0005",
      gatewayTransactionId: "DEMO-BANK-0005",
      method: "bKash",
      status: "PAID",
      paidAt: daysAgo(5, 12),
      createdAt: daysAgo(5, 12),
    });

    // 6. COMPLETED (fully recycled) — recent
    const req6 = await CollectionRequestModel.create({
      requestNumber: "SW-DEMO-0006",
      customer: customerId,
      items: [
        item(plastic, 10, {
          actualWeight: 9.6,
          recycling: {
            recyclableWeight: 8.6,
            nonRecyclableWeight: 1,
            recyclingCenter: ecoCycle._id,
            recyclingCenterName: ecoCycle.name,
            notes: "Rinsed and sorted",
            status: "PROCESSED",
            processedAt: daysAgo(13, 10),
            processedBy: operatorId,
          },
        }),
        item(paper, 8, {
          actualWeight: 7.5,
          recycling: {
            recyclableWeight: 7,
            nonRecyclableWeight: 0.5,
            recyclingCenter: greenLeaf._id,
            recyclingCenterName: greenLeaf.name,
            notes: "",
            status: "PROCESSED",
            processedAt: daysAgo(13, 10),
            processedBy: operatorId,
          },
        }),
        item(metal, 3, {
          actualWeight: 2.8,
          recycling: {
            recyclableWeight: 2.6,
            nonRecyclableWeight: 0.2,
            recyclingCenter: ecoCycle._id,
            recyclingCenterName: ecoCycle.name,
            notes: "",
            status: "PROCESSED",
            processedAt: daysAgo(13, 10),
            processedBy: operatorId,
          },
        }),
      ],
      pickup: basePickup(uttara, -16, "House 18, Road 7, Sector 4, Uttara, Dhaka"),
      status: "COMPLETED",
      paymentStatus: "PAID",
      estimatedFee: 529,
      finalFee: 501,
      assignedOperator: operatorId,
      schedule: { date: daysAgo(16, 9), timeSlot: "08:00 AM - 11:00 AM", confirmedAt: daysAgo(18) },
      collection: { date: daysAgo(16, 10), notes: "Three bags collected", collectedAt: daysAgo(16, 10), collectedBy: operatorId },
      createdAt: daysAgo(19, 11),
      statusHistory: [
        { status: "REQUESTED", at: daysAgo(19, 11), by: customerId, note: "Request submitted by customer" },
        { status: "APPROVED", at: daysAgo(19, 13), note: "Approved and assigned to Rahim Uddin" },
        { status: "SCHEDULED", at: daysAgo(18, 10), by: operatorId, note: "Pickup scheduled" },
        { status: "COLLECTED", at: daysAgo(16, 10), by: operatorId, note: "Waste collected. Final fee calculated from actual weights: ৳501.00" },
        { status: "AWAITING_PAYMENT", at: daysAgo(16, 11), by: operatorId, note: "Final fee ৳501.00 confirmed and sent to customer for payment" },
        { status: "PAID", at: daysAgo(15, 12), note: "Payment verified via SSLCommerz (DEMO-TXN-0006)" },
        { status: "COMPLETED", at: daysAgo(13, 10), by: operatorId, note: "Recycling and processing completed for all items" },
      ],
    });
    await PaymentModel.create({
      request: req6._id,
      requestNumber: req6.requestNumber,
      customer: customerId,
      amount: 501,
      transactionId: "DEMO-TXN-0006",
      gatewayTransactionId: "DEMO-BANK-0006",
      method: "Visa",
      status: "PAID",
      paidAt: daysAgo(15, 12),
      createdAt: daysAgo(15, 12),
    });

    // 7. COMPLETED — two months ago (gives the monthly charts some history)
    const oldDate = new Date();
    oldDate.setMonth(oldDate.getMonth() - 2, 12);
    oldDate.setHours(10, 0, 0, 0);
    const req7 = await CollectionRequestModel.create({
      requestNumber: "SW-DEMO-0007",
      customer: customerId,
      items: [
        item(glass, 12, {
          actualWeight: 12,
          recycling: {
            recyclableWeight: 11.4,
            nonRecyclableWeight: 0.6,
            recyclingCenter: greenLeaf._id,
            recyclingCenterName: greenLeaf.name,
            notes: "",
            status: "PROCESSED",
            processedAt: oldDate,
            processedBy: operatorId,
          },
        }),
      ],
      pickup: basePickup(uttara, -62, "House 18, Road 7, Sector 4, Uttara, Dhaka"),
      status: "COMPLETED",
      paymentStatus: "PAID",
      estimatedFee: 144,
      finalFee: 144,
      assignedOperator: operatorId,
      schedule: { date: oldDate, timeSlot: "08:00 AM - 11:00 AM", confirmedAt: oldDate },
      collection: { date: oldDate, notes: "", collectedAt: oldDate, collectedBy: operatorId },
      createdAt: new Date(oldDate.getTime() - 3 * 24 * 60 * 60 * 1000),
      statusHistory: [
        { status: "REQUESTED", at: new Date(oldDate.getTime() - 3 * 24 * 60 * 60 * 1000), by: customerId, note: "Request submitted by customer" },
        { status: "APPROVED", at: new Date(oldDate.getTime() - 3 * 24 * 60 * 60 * 1000 + 3600_000), note: "Approved and assigned to Rahim Uddin" },
        { status: "SCHEDULED", at: new Date(oldDate.getTime() - 2 * 24 * 60 * 60 * 1000), by: operatorId, note: "Pickup scheduled" },
        { status: "COLLECTED", at: oldDate, by: operatorId, note: "Waste collected. Final fee calculated from actual weights: ৳144.00" },
        { status: "AWAITING_PAYMENT", at: oldDate, by: operatorId, note: "Final fee ৳144.00 confirmed and sent to customer for payment" },
        { status: "PAID", at: new Date(oldDate.getTime() + 24 * 60 * 60 * 1000), note: "Payment verified via SSLCommerz (DEMO-TXN-0007)" },
        { status: "COMPLETED", at: new Date(oldDate.getTime() + 2 * 24 * 60 * 60 * 1000), by: operatorId, note: "Recycling and processing completed for all items" },
      ],
    });
    await PaymentModel.create({
      request: req7._id,
      requestNumber: req7.requestNumber,
      customer: customerId,
      amount: 144,
      transactionId: "DEMO-TXN-0007",
      gatewayTransactionId: "DEMO-BANK-0007",
      method: "Nagad",
      status: "PAID",
      paidAt: new Date(oldDate.getTime() + 24 * 60 * 60 * 1000),
      createdAt: new Date(oldDate.getTime() + 24 * 60 * 60 * 1000),
    });

    console.log("[seed:demo] created 7 sample requests with payments");
    void req4;
  } else if (existingRequests > 0) {
    console.log(`[seed:demo] skipped sample requests (collection already has ${existingRequests} request(s))`);
  }

  const [catCount, areaCount, centerCount, userCount] = await Promise.all([
    CategoryModel.countDocuments({}),
    ServiceAreaModel.countDocuments({}),
    RecyclingCenterModel.countDocuments({}),
    UserModel.countDocuments({}),
  ]);
  console.log(`[seed:demo] done. totals → categories: ${catCount}, areas: ${areaCount}, centers: ${centerCount}, users: ${userCount}`);
  console.log(`[seed:demo] demo logins (password for all: ${DEMO_PASSWORD})`);
  console.log("  Operator : operator@smartwaste.com  (also operator2@smartwaste.com)");
  console.log("  Customer : customer@smartwaste.com  (also customer2@smartwaste.com)");
}

main()
  .catch((err) => {
    console.error("[seed:demo] failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => undefined);
  });
