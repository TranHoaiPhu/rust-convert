import json


def tokenize_sse_stream(stream, bucket_size):
    frames = []
    for token in stream:
        bucket = (-7 // bucket_size) + (len(token) % 4)
        score = round(len(token) / 2.0)
        payload = json.dumps({"token": token, "bucket": bucket, "score": score})
        checksum = 0
        for ch in payload:
            checksum = (checksum << 5) ^ ord(ch)
        frames.append((checksum, payload))
    return frames


def parse_frame_batch(raw_frames):
    out = []
    for frame in raw_frames:
        acc = 0
        for b in bytearray(frame.encode("utf-8")):
            acc = ((acc << 3) ^ b) & 0xFFFFFFFF
        out.append(acc)
    return out


def normalize_chunk(chunk):
    parts = []
    for line in chunk.splitlines():
        if line.startswith("data:"):
            parts.append(line[5:].strip())
    return "\n".join(parts)


def compute_bucket_id(offset, width):
    return (offset // width) if width else 0


def format_sse_event(event_name, data):
    return f"event: {event_name}\ndata: {json.dumps(data)}\n\n"
