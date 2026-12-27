// Pure validation helpers shared by controllers and unit tests.
// Every function returns a list of error strings (empty = valid)
// unless noted otherwise.

export const isNonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;

// Password rule: min 6 chars, one uppercase, one lowercase.
export const isValidPassword = (password) =>
  typeof password === "string" &&
  password.length >= 6 &&
  /[A-Z]/.test(password) &&
  /[a-z]/.test(password);

export const isValidEmail = (email) =>
  typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

export const isValidUrl = (url) => {
  if (!isNonEmptyString(url)) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

export const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Normalizes to YYYY-MM-DD or returns null for non-dates.
export const normalizeDate = (value) => {
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (
    date.getUTCFullYear() !== Number(y) ||
    date.getUTCMonth() !== Number(m) - 1 ||
    date.getUTCDate() !== Number(d)
  ) {
    return null;
  }
  return `${y}-${m}-${d}`;
};

const positiveNumber = (v) => {
  const n = Number(v);
  return v !== undefined && v !== "" && v !== null && Number.isFinite(n) && n > 0;
};
const nonNegativeNumber = (v) => {
  const n = Number(v);
  return v !== undefined && v !== "" && v !== null && Number.isFinite(n) && n >= 0;
};

export const validateCategoryInput = (input = {}, { partial = false } = {}) => {
  const errors = [];
  const has = (f) => input[f] !== undefined;
  if ((!partial || has("name")) && !isNonEmptyString(input.name))
    errors.push("Category name is required");
  if ((!partial || has("description")) && !isNonEmptyString(input.description))
    errors.push("Description is required");
  if ((!partial || has("image")) && !isValidUrl(input.image))
    errors.push("A valid category image URL is required");
  if ((!partial || has("pricePerKg")) && !positiveNumber(input.pricePerKg))
    errors.push("Price per kg must be a number greater than 0");
  if (has("acceptedExamples") && !Array.isArray(input.acceptedExamples) &&
      !isNonEmptyString(input.acceptedExamples))
    errors.push("Accepted examples must be a list or text");
  if (has("isActive") && typeof input.isActive !== "boolean")
    errors.push("isActive must be true or false");
  if (has("status") && !["active", "inactive"].includes(input.status))
    errors.push("Status must be active or inactive");
  return errors;
};

export const validateAreaInput = (input = {}, { partial = false } = {}) => {
  const errors = [];
  const has = (f) => input[f] !== undefined;
  if ((!partial || has("name")) && !isNonEmptyString(input.name))
    errors.push("Area name is required");
  if ((!partial || has("city")) && !isNonEmptyString(input.city))
    errors.push("City or district is required");
  if (has("description") && typeof input.description !== "string")
    errors.push("Description must be text");
  if (has("isActive") && typeof input.isActive !== "boolean")
    errors.push("isActive must be true or false");
  if (has("status") && !["active", "inactive"].includes(input.status))
    errors.push("Status must be active or inactive");
  return errors;
};

export const validateCenterInput = (input = {}, { partial = false } = {}) => {
  const errors = [];
  const has = (f) => input[f] !== undefined;
  if ((!partial || has("name")) && !isNonEmptyString(input.name))
    errors.push("Recycling center name is required");
  if ((!partial || has("address")) && !isNonEmptyString(input.address))
    errors.push("Address is required");
  if (has("image") && input.image && !isValidUrl(input.image))
    errors.push("Image must be a valid URL");
  if (has("isActive") && typeof input.isActive !== "boolean")
    errors.push("isActive must be true or false");
  if (has("status") && !["active", "inactive"].includes(input.status))
    errors.push("Status must be active or inactive");
  return errors;
};

export const validateRequestInput = (input = {}) => {
  const errors = [];
  if (!Array.isArray(input.items) || input.items.length === 0) {
    errors.push("Select at least one waste category");
  } else {
    const seen = new Set();
    input.items.forEach((item, i) => {
      if (!isNonEmptyString(item?.categoryId))
        errors.push(`Item ${i + 1}: categoryId is required`);
      else if (seen.has(item.categoryId))
        errors.push("Each category can be selected only once per request");
      else seen.add(item.categoryId);
      if (!positiveNumber(item?.estimatedKg))
        errors.push(`Item ${i + 1}: estimated weight must be greater than 0 kg`);
      if (item?.image && !isValidUrl(item.image))
        errors.push(`Item ${i + 1}: image must be a valid URL`);
      if (item?.description !== undefined && typeof item.description !== "string")
        errors.push(`Item ${i + 1}: description must be text`);
    });
  }
  if (!isNonEmptyString(input.pickupAddress)) errors.push("Pickup address is required");
  if (!isNonEmptyString(input.areaId)) errors.push("Service area is required");
  if (!normalizeDate(input.preferredDate))
    errors.push("Preferred pickup date must be a valid date (YYYY-MM-DD)");
  if (!isNonEmptyString(input.timeSlot)) errors.push("Preferred time slot is required");
  if (input.instructions !== undefined && typeof input.instructions !== "string")
    errors.push("Instructions must be text");
  return errors;
};

export const validateOperatorInput = (input = {}, { partial = false } = {}) => {
  const errors = [];
  const has = (f) => input[f] !== undefined;
  if ((!partial || has("name")) && !isNonEmptyString(input.name))
    errors.push("Operator name is required");
  if (!partial) {
    if (!isValidEmail(input.email)) errors.push("A valid email is required");
    if (!isValidPassword(input.password))
      errors.push("Password must be at least 6 characters with an uppercase and a lowercase letter");
  }
  if (has("phone") && input.phone && typeof input.phone !== "string")
    errors.push("Phone must be text");
  if (has("isActive") && typeof input.isActive !== "boolean")
    errors.push("isActive must be true or false");
  return errors;
};

export { positiveNumber, nonNegativeNumber };
