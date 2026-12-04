import struct


HEADER_FORMAT = ">QdI"
HEADER_BYTES = 20


def pack_record_batch(records):
    """Pack fixed numeric telemetry rows into binary frames for coarse batch FFI."""
    frames = []
    for rec in records:
        ts = int(rec.get("ts", 0))
        val = float(rec.get("val", 0.0))
        flags = int(rec.get("flags", 0))
        header = struct.pack(HEADER_FORMAT, ts, val, flags)
        frames.append(header)
    return frames


def unpack_single_header(raw_bytes):
    if len(raw_bytes) != HEADER_BYTES:
        raise ValueError("invalid frame length")
    ts, val, flags = struct.unpack(HEADER_FORMAT, raw_bytes)
    return {"ts": ts, "val": val, "flags": flags}


def decode_header_size():
    return HEADER_BYTES


def validate_record_shape(rec):
    if not isinstance(rec, dict):
        return False
    if "ts" not in rec:
        return False
    if "val" not in rec:
        return False
    return True


def summarize_batch_meta(records):
    total = len(records)
    if total == 0:
        return {"count": 0, "first_ts": 0, "last_ts": 0}
    first_ts = int(records[0].get("ts", 0))
    last_ts = int(records[-1].get("ts", 0))
    return {"count": total, "first_ts": first_ts, "last_ts": last_ts}


def batch_byte_budget(count):
    if count <= 0:
        return 0
    return count * HEADER_BYTES


def split_fixed_chunks(blob, max_frames):
    if max_frames <= 0:
        return []
    stride = max_frames * HEADER_BYTES
    return [blob[i:i + stride] for i in range(0, len(blob), stride)]


def estimate_packet_overhead(record_count, mtu=1400):
    payload_bytes = batch_byte_budget(record_count)
    if payload_bytes == 0:
        return 0
    packets = (payload_bytes + mtu - 1) // mtu
    return packets * 40
