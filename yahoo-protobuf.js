/* Minimal protobuf decoder for Yahoo's PricingData message.
   Schema field numbers mirror Yahoo's current streamer payload. */

const textDecoder = new TextDecoder();

const STRING_FIELDS = {
  1: "id", 4: "currency", 5: "exchange", 13: "short_name",
  18: "underlying_symbol", 30: "from_currency", 31: "last_market"
};

const FLOAT_FIELDS = {
  2: "price", 8: "change_percent", 10: "day_high", 11: "day_low",
  12: "change", 15: "open_price", 16: "previous_close",
  17: "strike_price", 23: "bid", 25: "ask"
};

const SINT_FIELDS = {
  3: "time", 9: "day_volume", 14: "expire_date", 19: "open_interest",
  20: "options_type", 21: "mini_option", 22: "last_size", 24: "bid_size",
  26: "ask_size", 27: "price_hint", 28: "vol_24hr", 29: "vol_all_currencies"
};

const INT_FIELDS = { 6: "quote_type", 7: "market_hours" };
const DOUBLE_FIELDS = { 32: "circulating_supply", 33: "market_cap" };

function base64ToBytes(str) {
  const binary = atob(str);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function readVarint(bytes, pos) {
  let value = 0n;
  let shift = 0n;
  let i = pos;
  while (i < bytes.length) {
    const b = BigInt(bytes[i++]);
    value |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) return [value, i];
    shift += 7n;
    if (shift > 70n) throw new Error("Invalid protobuf varint");
  }
  throw new Error("Truncated protobuf varint");
}

function zigzag64(n) {
  return (n >> 1n) ^ (-(n & 1n));
}

export function decodePricingData(base64) {
  const bytes = base64ToBytes(base64);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = {};
  let pos = 0;

  while (pos < bytes.length) {
    const [tagBig, next] = readVarint(bytes, pos);
    pos = next;
    const tag = Number(tagBig);
    const field = tag >>> 3;
    const wire = tag & 7;

    if (wire === 2) {
      const [lenBig, p2] = readVarint(bytes, pos);
      pos = p2;
      const len = Number(lenBig);
      if (pos + len > bytes.length) throw new Error("Truncated protobuf field");
      if (STRING_FIELDS[field]) {
        out[STRING_FIELDS[field]] = textDecoder.decode(bytes.subarray(pos, pos + len));
      }
      pos += len;
      continue;
    }

    if (wire === 5) {
      if (pos + 4 > bytes.length) throw new Error("Truncated protobuf float");
      if (FLOAT_FIELDS[field]) out[FLOAT_FIELDS[field]] = view.getFloat32(pos, true);
      pos += 4;
      continue;
    }

    if (wire === 1) {
      if (pos + 8 > bytes.length) throw new Error("Truncated protobuf double");
      if (DOUBLE_FIELDS[field]) out[DOUBLE_FIELDS[field]] = view.getFloat64(pos, true);
      pos += 8;
      continue;
    }

    if (wire === 0) {
      const [raw, p2] = readVarint(bytes, pos);
      pos = p2;
      if (SINT_FIELDS[field]) out[SINT_FIELDS[field]] = Number(zigzag64(raw));
      else if (INT_FIELDS[field]) out[INT_FIELDS[field]] = Number(raw);
      continue;
    }

    throw new Error(`Unsupported protobuf wire type ${wire}`);
  }

  return out;
}
