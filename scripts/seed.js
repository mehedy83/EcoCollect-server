import "dotenv/config";

// Demo seed: 6 waste categories, 6 Dhaka service areas, 3 recycling
// centers, a demo operator + customer (created through BetterAuth so
// they can really log in), and sample requests across the workflow
// (REQUESTED / APPROVED / SCHEDULED / AWAITING_PAYMENT / PAID /
// COMPLETED) with consistent fees, payments and notifications.
// Idempotent-ish: categories/areas/centers upsert by name, previous
// demo requests/transactions are removed first.
// Run with: npm run seed
// Requires MONGODB_URI, DB_NAME, BETTER_AUTH_SECRET, BETTER_AUTH_URL.

const { auth } = await import("../src/config/auth.js");
const { client, connectDB, db } = await import("../src/config/db.js");
const { calculateEstimatedFee, calculateFinalFee, round2 } =
  await import("../src/lib/workflow.js");

const img = (id) => `https://images.unsplash.com/${id}?w=900&q=80&auto=format&fit=crop`;
// Category images are item-matched photos hosted on Cloudinary
// (plastic bottles, cardboard boxes, glass bottles, aluminium can
// bales, circuit boards, compost) and verified visually.

const CATEGORIES = [
  {
    name: "Plastic",
    description: "PET bottles, containers, bags and other household plastic waste, sorted and recycled into new products.",
    image: "https://res.cloudinary.com/fksqvog6/image/upload/w_900,q_auto,f_auto/v1798465603/ecocollect/nak3awpm7arbcnhri8bs.jpg",
    pricePerKg: 30,
    acceptedExamples: ["PET bottles", "Plastic containers", "Polythene bags", "Plastic chairs"],
  },
  {
    name: "Paper & Cardboard",
    description: "Newspapers, office paper, cartons and cardboard packaging collected for paper recycling mills.",
    image: "https://res.cloudinary.com/fksqvog6/image/upload/w_900,q_auto,f_auto/v1798465635/ecocollect/zozlsuxg1jbxyc0rjv2l.webp",
    pricePerKg: 20,
    acceptedExamples: ["Newspapers", "Cardboard boxes", "Office paper", "Books & magazines"],
  },
  {
    name: "Glass",
    description: "Glass bottles and jars, carefully collected and sent for crushing and remelting.",
    image: "https://res.cloudinary.com/fksqvog6/image/upload/w_900,q_auto,f_auto/v1798465637/ecocollect/cwsbbmoqomjx3ch8nqgr.webp",
    pricePerKg: 15,
    acceptedExamples: ["Glass bottles", "Jam jars", "Broken glass (wrapped)"],
  },
  {
    name: "Metal",
    description: "Tin, aluminium, iron and other scrap metal with high recycling value.",
    image: "https://res.cloudinary.com/fksqvog6/image/upload/w_900,q_auto,f_auto/v1798465639/ecocollect/jxnrmntsldcquumfajop.jpg",
    pricePerKg: 60,
    acceptedExamples: ["Tin cans", "Aluminium cans", "Iron rods", "Old utensils"],
  },
  {
    name: "E-Waste",
    description: "Old electronics and batteries handled safely so hazardous parts never reach landfills.",
    image: "https://res.cloudinary.com/fksqvog6/image/upload/w_900,q_auto,f_auto/v1798465640/ecocollect/zdvc9lm1t5r7jbx4694i.jpg",
    pricePerKg: 80,
    acceptedExamples: ["Old phones", "Laptops & chargers", "Batteries", "Cables & adapters"],
  },
  {
    name: "Organic",
    description: "Kitchen and garden waste turned into compost instead of rotting in landfills.",
    image: "https://res.cloudinary.com/fksqvog6/image/upload/w_900,q_auto,f_auto/v1798465641/ecocollect/o1yjdgiekmyvwk0dwgtf.webp",
    pricePerKg: 10,
    acceptedExamples: ["Vegetable peels", "Food scraps", "Garden leaves", "Tea leaves"],
  },
];

const AREAS = [
  { name: "Dhanmondi", city: "Dhaka", description: "Lake-side residential area, daily pickup routes." },
  { name: "Uttara", city: "Dhaka", description: "Northern Dhaka sectors with morning and evening slots." },
  { name: "Mirpur", city: "Dhaka", description: "Mirpur 1–12 and Pallabi covered six days a week." },
  { name: "Banani", city: "Dhaka", description: "Banani and Gulshan-adjacent blocks, premium same-day slots." },
  { name: "Mohammadpur", city: "Dhaka", description: "Mohammadpur and Shyamoli residential coverage." },
  { name: "Gulshan", city: "Dhaka", description: "Gulshan 1 & 2, offices and households." },
];

const CENTERS = [
  {
    name: "EcoCollect Recycling Center — Tejgaon",
    address: "Tejgaon Industrial Area, Dhaka",
    city: "Dhaka",
    description: "Main sorting and plastic/paper recycling facility.",
    image: img("photo-1530587191325-3db32d826c18"),
    phone: "01700000001",
  },
  {
    name: "GreenLoop E-Waste Facility — Gazipur",
    address: "Board Bazar, Gazipur",
    city: "Gazipur",
    description: "Certified e-waste dismantling and metal recovery.",
    image: img("photo-1611284446314-60a58ac0deb9"),
    phone: "01700000002",
  },
  {
    name: "Dhaka Compost Plant — Aminbazar",
    address: "Aminbazar, Savar, Dhaka",
    city: "Dhaka",
    description: "Organic waste composting plant producing soil conditioner.",
    image: img("photo-1416879595882-3373a0480b5b"),
    phone: "01700000003",
  },
];

const DEMO_USERS = [
  { name: "Demo Operator", email: "operator@ecocollect.demo", password: "Operator123", phone: "01711111111", role: "operator" },
  { name: "Demo Customer", email: "customer@ecocollect.demo", password: "Customer123", phone: "01722222222", role: "customer" },
];

const upsertByName = async (collection, docs) => {
  const byName = {};
  for (const doc of docs) {
    const now = new Date();
    const saved = await db.collection(collection).findOneAndUpdate(
      { name: doc.name },
      { $set: { ...doc, isActive: true, updatedAt: now }, $setOnInsert: { createdAt: now } },
      { upsert: true, returnDocument: "after" }
    );
    byName[doc.name] = saved;
  }
  return byName;
};

try {
  await connectDB();

  const categories = await upsertByName("categories", CATEGORIES);
  const areas = await upsertByName("areas", AREAS);
  const centers = await upsertByName("recyclingCenters", CENTERS);
  console.log(`Seeded ${Object.keys(categories).length} categories, ${Object.keys(areas).length} areas, ${Object.keys(centers).length} recycling centers`);

  const users = {};
  for (const demo of DEMO_USERS) {
    const existing = await db.collection("users").findOne({ email: demo.email });
    if (!existing) {
      await auth.api.signUpEmail({
        body: { name: demo.name, email: demo.email, password: demo.password, phone: demo.phone },
      });
    }
    users[demo.role] = await db.collection("users").findOneAndUpdate(
      { email: demo.email },
      { $set: { role: demo.role, phone: demo.phone, name: demo.name, isActive: true, updatedAt: new Date() } },
      { returnDocument: "after" }
    );
    console.log(`Demo ${demo.role} ready: ${demo.email}`);
  }
  const customer = users.customer;
  const operator = users.operator;

  // Remove previous demo requests/transactions/notifications.
  const old = await db.collection("requests")
    .find({ requestNumber: { $regex: "^EC-2026-9" } }, { projection: { _id: 1 } })
    .toArray();
  await db.collection("requests").deleteMany({ requestNumber: { $regex: "^EC-2026-9" } });
  await db.collection("transactions").deleteMany({ tranId: { $regex: "^ECDEMO" } });
  await db.collection("notifications").deleteMany({
    requestId: { $in: old.map((r) => String(r._id)) },
  });

  const item = (categoryName, estimatedKg, extra = {}) => {
    const category = categories[categoryName];
    return {
      categoryId: String(category._id),
      categoryName,
      categoryImage: category.image,
      image: category.image,
      pricePerKg: category.pricePerKg,
      estimatedKg,
      description: "",
      actualKg: null,
      recyclableKg: null,
      nonRecyclableKg: null,
      processingStatus: "PENDING",
      ...extra,
    };
  };

  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
  const dateStr = (d) => d.toISOString().slice(0, 10);

  const baseRequest = (n, createdAt, areaName, items) => ({
    requestNumber: `EC-2026-900${n}`,
    customerId: String(customer._id),
    customerEmail: customer.email,
    customerName: customer.name,
    customerPhone: customer.phone,
    items,
    pickupAddress: "House 12, Road 5, Dhanmondi, Dhaka",
    areaId: String(areas[areaName]._id),
    areaName,
    city: "Dhaka",
    preferredDate: dateStr(new Date(createdAt.getTime() + 3 * 24 * 60 * 60 * 1000)),
    timeSlot: "9 AM - 12 PM",
    instructions: "Please call before arriving.",
    estimatedFee: calculateEstimatedFee(items),
    totalEstimatedKg: round2(items.reduce((s, i) => s + i.estimatedKg, 0)),
    finalFee: null,
    totalActualKg: null,
    status: "REQUESTED",
    paymentStatus: "UNPAID",
    operatorId: null, operatorName: null, operatorEmail: null, operatorPhone: null,
    scheduledDate: null, scheduledTimeSlot: null,
    collectedAt: null, collectionNotes: "", proofImage: null,
    recyclingCenterId: null, recyclingCenterName: null, processingNotes: "",
    rejectionReason: null,
    statusHistory: [{ status: "REQUESTED", at: createdAt, note: "Request submitted" }],
    createdAt,
    updatedAt: createdAt,
  });

  const assign = (req, at) => {
    req.operatorId = String(operator._id);
    req.operatorName = operator.name;
    req.operatorEmail = operator.email;
    req.operatorPhone = operator.phone;
    req.statusHistory.push({ status: "APPROVED", at, note: `Approved and assigned to ${operator.name}` });
  };
  const schedule = (req, at) => {
    req.scheduledDate = dateStr(new Date(at.getTime() + 24 * 60 * 60 * 1000));
    req.scheduledTimeSlot = "9 AM - 12 PM";
    req.statusHistory.push({ status: "SCHEDULED", at, note: "Pickup scheduled" });
  };
  const collect = (req, at) => {
    req.finalFee = calculateFinalFee(req.items);
    req.totalActualKg = round2(req.items.reduce((s, i) => s + i.actualKg, 0));
    req.collectedAt = at;
    req.collectionNotes = "Collected from doorstep, weighed on portable scale.";
    req.statusHistory.push(
      { status: "COLLECTED", at, note: `Collected ${req.totalActualKg} kg` },
      { status: "AWAITING_PAYMENT", at, note: `Final fee ৳${req.finalFee}` }
    );
  };

  const requests = [];

  // 1 REQUESTED (recent)
  requests.push(baseRequest(1, daysAgo(1), "Dhanmondi", [item("Plastic", 12), item("Paper & Cardboard", 8)]));

  // 2 APPROVED
  const r2 = baseRequest(2, daysAgo(4), "Uttara", [item("Glass", 10), item("Metal", 5)]);
  assign(r2, daysAgo(3)); r2.status = "APPROVED"; requests.push(r2);

  // 3 SCHEDULED
  const r3 = baseRequest(3, daysAgo(8), "Mirpur", [item("Organic", 20), item("Plastic", 6)]);
  assign(r3, daysAgo(7)); schedule(r3, daysAgo(6)); r3.status = "SCHEDULED"; requests.push(r3);

  // 4 AWAITING_PAYMENT
  const r4 = baseRequest(4, daysAgo(15), "Banani", [
    item("E-Waste", 4, { actualKg: 4.5 }),
    item("Metal", 6, { actualKg: 5.5 }),
  ]);
  assign(r4, daysAgo(14)); schedule(r4, daysAgo(13)); collect(r4, daysAgo(12));
  r4.status = "AWAITING_PAYMENT"; requests.push(r4);

  // 5 PAID (ready for recycling)
  const r5 = baseRequest(5, daysAgo(40), "Gulshan", [
    item("Plastic", 15, { actualKg: 14 }),
    item("Paper & Cardboard", 10, { actualKg: 11 }),
  ]);
  assign(r5, daysAgo(39)); schedule(r5, daysAgo(38)); collect(r5, daysAgo(37));
  r5.status = "PAID"; r5.paymentStatus = "PAID"; r5.paidAt = daysAgo(36);
  r5.statusHistory.push({ status: "PAID", at: daysAgo(36), note: `Paid ৳${r5.finalFee} via SSLCommerz` });
  requests.push(r5);

  // 6 COMPLETED (fully recycled)
  const r6 = baseRequest(6, daysAgo(75), "Mohammadpur", [
    item("Plastic", 20, { actualKg: 20, recyclableKg: 15, nonRecyclableKg: 5, processingStatus: "PROCESSED" }),
    item("Organic", 25, { actualKg: 24, recyclableKg: 22, nonRecyclableKg: 2, processingStatus: "PROCESSED" }),
  ]);
  assign(r6, daysAgo(74)); schedule(r6, daysAgo(73)); collect(r6, daysAgo(72));
  r6.status = "COMPLETED"; r6.paymentStatus = "PAID"; r6.paidAt = daysAgo(71);
  r6.completedAt = daysAgo(69);
  const center = centers["EcoCollect Recycling Center — Tejgaon"];
  r6.recyclingCenterId = String(center._id);
  r6.recyclingCenterName = center.name;
  r6.processingNotes = "Sorted at Tejgaon center; organic sent to composting.";
  r6.statusHistory.push(
    { status: "PAID", at: daysAgo(71), note: `Paid ৳${r6.finalFee} via SSLCommerz` },
    { status: "COMPLETED", at: daysAgo(69), note: "Recycling completed" }
  );
  requests.push(r6);

  const inserted = await db.collection("requests").insertMany(requests);
  const ids = Object.values(inserted.insertedIds);
  console.log(`Seeded ${requests.length} sample requests (${requests.map((r) => r.status).join(", ")})`);

  // Successful transactions for PAID + COMPLETED.
  const transactions = [r5, r6].map((req, i) => ({
    requestId: String(ids[i + 4]),
    requestNumber: req.requestNumber,
    customerId: String(customer._id),
    customerEmail: customer.email,
    customerName: customer.name,
    amount: req.finalFee,
    currency: "BDT",
    tranId: `ECDEMO${9005 + i}`,
    status: "SUCCESS",
    method: "VISA",
    valId: null,
    paidAt: req.paidAt,
    createdAt: req.paidAt,
    updatedAt: req.paidAt,
  }));
  await db.collection("transactions").insertMany(transactions);
  console.log(`Seeded ${transactions.length} successful transactions`);

  const notifications = [
    { userId: String(customer._id), title: "Payment due", message: `Final fee ৳${r4.finalFee} for request ${r4.requestNumber}. Please pay online.`, type: "COLLECTED", requestId: String(ids[3]), isRead: false, createdAt: daysAgo(12) },
    { userId: String(operator._id), title: "Payment received", message: `Request ${r5.requestNumber} is paid and ready for recycling.`, type: "PAYMENT", requestId: String(ids[4]), isRead: false, createdAt: daysAgo(36) },
    { userId: String(customer._id), title: "Recycling completed", message: `Your waste from request ${r6.requestNumber} has been recycled. Thank you!`, type: "COMPLETED", requestId: String(ids[5]), isRead: true, createdAt: daysAgo(69) },
  ];
  await db.collection("notifications").insertMany(notifications);
  console.log(`Seeded ${notifications.length} notifications`);
  console.log("Seed complete. Demo logins: operator@ecocollect.demo / Operator123, customer@ecocollect.demo / Customer123");
} catch (error) {
  console.error("Seed failed:", error);
  process.exitCode = 1;
} finally {
  await client.close();
}
