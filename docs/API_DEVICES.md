<!-- Bản đồng bộ từ docs/repositories/cter-ai-harness-service/API_DEVICES.md (bản chuẩn). Sửa ở đó trước. -->
# ⌚ API Devices — đẩy message xuống Watchy qua WebSocket

> [!abstract] TL;DR
> Bật bằng `DEVICE_PUSH_TOKENS=deviceId:token,…`. Đồng hồ (và simulator trong monitoring) giữ một socket **`wss /ws/device`**; admin gửi message bằng **`POST /api/devices/:id/messages`**, có socket là xuống ngay, không có thì nằm trong mailbox RAM đến khi thiết bị nối lại. Monitoring xem live log qua **`wss /ws/admin`**. Không chạm Neon / R2 / Pinecone, chỉ chạy **1 instance**.

## 1. 🔀 Luồng

```mermaid
sequenceDiagram
    participant W as Watchy / simulator
    participant H as Harness DevicePushHub
    participant M as Monitoring tab Watchy
    W->>H: WS /ws/device
    W->>H: hello {deviceId, token, lastSeq, epoch}
    H-->>W: welcome {heartbeatSec, replay, epoch}
    H-->>W: msg … (mailbox chưa ack)
    M->>H: POST /api/devices/watchy-01/messages
    H-->>M: 202 {seq, delivered}
    H->>W: msg {seq, text, textAscii, vibrate}
    W->>H: ack {seq}
    H--)M: event message.acked (/ws/admin)
```

## 2. 📡 `/ws/device` — frame JSON

| Hướng | `type` | Trường | Ghi chú |
|---|---|---|---|
| C→S | `hello` | `deviceId`, `token`, `lastSeq`, `epoch?`, `fw?`, `batt?` (mV), `rssi?` | Frame đầu tiên, trong `DEVICE_PUSH_HELLO_TIMEOUT_MS`. Token **không** đặt trong URL |
| S→C | `welcome` | `serverTime`, `heartbeatSec`, `replay`, `epoch` | `epoch` đổi mỗi lần server khởi động; client gửi lại trong `hello` sau |
| S→C | `msg` | `seq`, `id`, `text`, `textAscii`, `ttlSec`, `vibrate` | `textAscii` = bỏ dấu tiếng Việt, ký tự ngoài ASCII in được thành `?` |
| C→S | `ack` | `seq` | Ack cộng dồn: xoá mọi message có seq ≤ giá trị này |
| C→S | `status` | `batt?`, `rssi?`, `mode?` | Định kỳ (firmware: 10 phút) |
| C→S | `bye` | `reason`: `low_battery` \| `user` \| `sleep_cmd` | Trước khi chủ động đóng |
| S→C | `cmd` | `name`: `sleep` \| `redraw` | Chỉ gửi khi thiết bị online |
| S→C | `closing` | `code`, `reason` | Gửi ngay trước mọi lần server đóng chủ động (arduinoWebSockets không đưa mã close lên callback) |

`lastSeq` trong `hello` được coi là đã ack **chỉ khi** `epoch` trùng epoch hiện tại của server.

**Mã close:** `4001` kick (thiết bị tự nối lại) · `4003` block (từ chối đến khi unblock) · `4401` sai token / không gửi hello kịp / frame đầu không phải hello · `4409` cùng deviceId nối lần nữa (socket cũ bị thay) · `4503` device push bị **tắt bằng công tắc** trên monitoring · `1001` server dừng · `1009` frame vào > 1 KB.

## 3. 🔐 `/ws/admin` — live log

Frame đầu: `{"type":"auth","token":"<ADMIN_TOKEN>"}` → `{"type":"ready","epoch","devices":[…],"events":[…]}` rồi `{"type":"event","event":{id,at,type,deviceId?,detail?}}`. Socket chỉ đọc; thao tác đi qua REST. Không đặt `ADMIN_TOKEN` → upgrade trả 503. Tối đa 8 socket.

Event: `device.connected` · `device.disconnected` (`code`) · `device.replaced` · `device.kicked` · `device.blocked` · `device.unblocked` · `device.status` · `device.bye` · `auth.failed` (`reason`: `bad_token` · `unknown_device` · `hello_timeout` · `first_frame_not_hello` · `admin_auth`) · `frame.invalid` · `message.queued` · `message.sent` (`replay`) · `message.acked` (`via`) · `message.expired` · `message.dropped` · `command.sent` · `push.enabled` · `push.disabled`. Không event nào chứa token.

## 4. 🌐 REST admin (Bearer `ADMIN_TOKEN`)

| Method | Path | Body | Trả |
|---|---|---|---|
| GET | `/api/devices` | — | `{epoch, devices:[{deviceId, online, blocked, connectedAt, lastSeen, fw, batt, rssi, mode, pending, lastSeq}]}` |
| GET | `/api/devices/events?limit=100` | — | `{events}` (ring `DEVICE_PUSH_ADMIN_LOG_SIZE`) |
| GET | `/api/devices/switch` | — | `{active, switchedAt, devices, online, heartbeatSec}` (RAM, poll được) |
| POST | `/api/devices/switch` | `{active: true \| false}` | Như trên. Tắt ⇒ đóng mọi socket thiết bị 4503, từ chối `hello` mới, dừng ping, `messages`/`commands` trả 503. Trạng thái trong RAM: restart ⇒ bật lại |
| POST | `/api/devices/:id/messages` | `{text, ttlSec?, vibrate?}` | `202 {seq, id, delivered, pending}`; 400 khi text rỗng / quá `DEVICE_PUSH_MAX_TEXT_BYTES` |
| POST | `/api/devices/:id/disconnect` | — | `{ok, deviceId, wasOnline}` — close 4001 |
| POST | `/api/devices/:id/block` · `/unblock` | — | `{ok, deviceId, wasOnline?}` — close 4003 / mở lại |
| POST | `/api/devices/:id/commands` | `{name: "sleep" \| "redraw"}` | `202`; `409` khi thiết bị offline |

Không có `DEVICE_PUSH_TOKENS` → mọi route **503**; deviceId không có trong danh sách → **404**.

```bash
curl -X POST "$HARNESS/api/devices/watchy-01/messages" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"Câu 1: B","vibrate":true}'
```

## 5. ⚙️ Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `DEVICE_PUSH_TOKENS` | (trống = tắt) | **Secret**. `deviceId:token,…`, token ≥ 32 ký tự ngẫu nhiên; sai định dạng → không khởi động |
| `DEVICE_PUSH_HEARTBEAT_SEC` | 120 (10–280) | Chu kỳ ping server |
| `DEVICE_PUSH_HELLO_TIMEOUT_MS` | 5000 | Hạn frame `hello` / `auth` |
| `DEVICE_PUSH_MAILBOX_SIZE` | 20 | Message chưa ack giữ lại mỗi thiết bị; đầy thì bỏ cái cũ nhất |
| `DEVICE_PUSH_MESSAGE_TTL_SEC` | 3600 | Hết hạn message chưa ack |
| `DEVICE_PUSH_MAX_TEXT_BYTES` | 512 (16–900) | Giới hạn byte UTF-8 |
| `DEVICE_PUSH_ADMIN_LOG_SIZE` | 200 | Ring live log |

## 🔗 Liên kết kiến thức

- Thiết kế 02 · DevOps harness
- Monitoring — tab Watchy · wwatchyh live mode
