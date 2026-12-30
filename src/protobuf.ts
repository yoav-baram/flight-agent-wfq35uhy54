/*
 * The little of protobuf's wire format that Google Flights needs: its
 * search filter is written in it (tfs.ts) and so are its prices
 * (googlePage.ts). https://protobuf.dev/programming-guides/encoding/
 */

const VARINT = 0;
const LENGTH_DELIMITED = 2;

function encodeVarint(value: number): number[] {
  const bytes: number[] = [];

  while (value > 0x7f) {
    bytes.push((value & 0x7f) | 0x80);
    value = Math.floor(value / 128);
  }

  return [...bytes, value];
}

export function numberField(field: number, value: number): number[] {
  return [...encodeVarint((field << 3) | VARINT), ...encodeVarint(value)];
}

/* For text and for nested messages. */
export function bytesField(
  field: number,
  value: string | number[]
): number[] {
  const bytes = [...Buffer.from(value as string)];

  return [
    ...encodeVarint((field << 3) | LENGTH_DELIMITED),
    ...encodeVarint(bytes.length),
    ...bytes,
  ];
}

/* The last value of each field, by field number. */
export function readFields(bytes: Buffer): Map<number, number | Buffer> {
  const fields = new Map<number, number | Buffer>();
  let position = 0;

  const readVarint = (): number => {
    let value = 0;
    let scale = 1;

    while (position < bytes.length) {
      const byte = bytes[position++];
      value += (byte & 0x7f) * scale;
      scale *= 128;

      if (byte < 0x80) {
        break;
      }
    }

    return value;
  };

  while (position < bytes.length) {
    const tag = readVarint();
    const field = Math.floor(tag / 8);
    const wireType = tag % 8;

    if (wireType === VARINT) {
      fields.set(field, readVarint());
    } else if (wireType === LENGTH_DELIMITED) {
      const length = readVarint();
      fields.set(field, bytes.subarray(position, position + length));
      position += length;
    } else {
      break; // not used by Google Flights
    }
  }

  return fields;
}
