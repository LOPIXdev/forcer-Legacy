import machine
import time
import network
import urequests
import _thread
import ntptime
import esp32
from neopixel import NeoPixel
from machine import UART, Pin
import random

WIFI_SSID = 'YOUR_WIFI_SSID'
WIFI_PASS = 'YOUR_WIFI_PASSWORD'
VPS_URL = 'http://forcer-bridge.example.invalid:5000'
PARLAKLIK = 40
SES_SEVIYESI = 20

pins = {
    'mola':  machine.Pin(12, machine.Pin.IN, machine.Pin.PULL_DOWN),
    'devam': machine.Pin(19, machine.Pin.IN, machine.Pin.PULL_DOWN),
    'bitir': machine.Pin(34, machine.Pin.IN),
    'hgb':   machine.Pin(22, machine.Pin.IN, machine.Pin.PULL_DOWN)
}

led_red    = machine.Pin(13, machine.Pin.OUT)
led_yellow = machine.Pin(25, machine.Pin.OUT)
led_green  = machine.Pin(26, machine.Pin.OUT)
buzzer     = machine.Pin(32, machine.Pin.OUT)

np_pin = machine.Pin(4, machine.Pin.OUT)
np = NeoPixel(np_pin, 8)

uart = UART(2, baudrate=9600, tx=Pin(17), rx=Pin(16))

last_states = {name: 0 for name in pins}
last_status_check = 0
last_command_time = 0
updating = False
sending = False
led_locked_until = 0
last_known_durum = 'idle'
ring_durum = 'idle'
ring_blink_state = False
last_ring_update = 0
last_ring_tick = 0
wifi_ok = False

mola_baslangic = 0
hgb_baslangic = 0
alarm_stage = 0
son_alarm_zamani = 0

SES_MOLA     = list(range(1, 6))
SES_HGB      = list(range(6, 11))
SES_DEVAM    = list(range(11, 16))
SES_BITIR    = list(range(16, 21))
SES_GUN_SONU = list(range(21, 24))

def dfplayer_cmd(cmd, param1=0, param2=0):
    buf = bytes([0x7E, 0xFF, 0x06, cmd, 0x00, param1, param2, 0xEF])
    uart.write(buf)
    time.sleep(0.1)

def dfplayer_init():
    dfplayer_cmd(0x0C)
    time.sleep(1)
    dfplayer_cmd(0x09, 0, 0x02)
    time.sleep(0.5)
    dfplayer_cmd(0x06, 0, SES_SEVIYESI)

def play(dosya_no):
    def _play():
        time.sleep(1.5)
        dfplayer_cmd(0x03, 0, dosya_no)
    _thread.start_new_thread(_play, ())

def play_random(liste):
    play(random.choice(liste))

def stop():
    dfplayer_cmd(0x16)

def ring(r, g, b):
    for i in range(8):
        np[i] = (r, g, b)
    np.write()

def ring_off():
    ring(0, 0, 0)

def update_ring():
    global ring_blink_state, last_ring_update
    now = time.ticks_ms()
    blink_durumlar = ('idle', 'hgb', 'wifi_error')
    if ring_durum in blink_durumlar:
        if time.ticks_diff(now, last_ring_update) >= 500:
            last_ring_update = now
            ring_blink_state = not ring_blink_state
            if ring_blink_state:
                if ring_durum == 'idle':
                    ring(PARLAKLIK, 0, 0)
                elif ring_durum == 'hgb':
                    ring(PARLAKLIK, PARLAKLIK, 0)
                elif ring_durum == 'wifi_error':
                    ring(PARLAKLIK, PARLAKLIK, PARLAKLIK)
            else:
                ring_off()
    else:
        if ring_durum == 'in_session':
            ring(0, PARLAKLIK, 0)
        elif ring_durum == 'on_break':
            ring(PARLAKLIK, PARLAKLIK, 0)
        elif ring_durum == 'day_closed':
            ring(PARLAKLIK, 0, 0)
        else:
            ring_off()

def set_ring(durum):
    global ring_durum, ring_blink_state, last_ring_update
    ring_durum = durum
    ring_blink_state = False
    last_ring_update = 0

def beep_ok():
    buzzer.value(1)
    time.sleep(0.1)
    buzzer.value(0)

def beep_success():
    buzzer.value(1)
    time.sleep(0.05)
    buzzer.value(0)
    time.sleep(0.05)
    buzzer.value(1)
    time.sleep(0.05)
    buzzer.value(0)

def beep_error():
    for _ in range(3):
        buzzer.value(1)
        time.sleep(0.05)
        buzzer.value(0)
        time.sleep(0.05)

def set_led(cmd):
    global led_locked_until, mola_baslangic, hgb_baslangic, alarm_stage, son_alarm_zamani
    led_red.value(0); led_yellow.value(0); led_green.value(0)
    if cmd == 'bitir':
        led_red.value(1)
        set_ring('idle')
        play_random(SES_BITIR)
        mola_baslangic = 0
        hgb_baslangic = 0
        alarm_stage = 0
        son_alarm_zamani = 0
    elif cmd == 'mola':
        led_yellow.value(1)
        set_ring('on_break')
        play_random(SES_MOLA)
        mola_baslangic = time.time()
        hgb_baslangic = 0
        alarm_stage = 0
        son_alarm_zamani = 0
    elif cmd == 'devam':
        led_green.value(1)
        set_ring('in_session')
        stop()
        play_random(SES_DEVAM)
        mola_baslangic = 0
        hgb_baslangic = 0
        alarm_stage = 0
        son_alarm_zamani = 0
    elif cmd == 'hgb':
        led_yellow.value(1)
        set_ring('hgb')
        play_random(SES_HGB)
        hgb_baslangic = time.time()
        mola_baslangic = 0
        alarm_stage = 0
        son_alarm_zamani = 0
    led_locked_until = time.time() + 12

def set_led_wifi_error():
    led_red.value(1)
    led_yellow.value(1)
    led_green.value(1)
    set_ring('wifi_error')

def connect_wifi():
    global wifi_ok
    wlan = network.WLAN(network.STA_IF)
    wlan.active(True)
    if wlan.isconnected():
        wifi_ok = True
        return True
    wlan.connect(WIFI_SSID, WIFI_PASS)
    print("WiFi baglaniyor...", end="")
    for _ in range(50):
        if wlan.isconnected():
            wifi_ok = True
            print(" Baglandi!")
            return True
        time.sleep(0.2)
        print(".", end="")
    wifi_ok = False
    print(" BASARISIZ!")
    return False

def sync_time():
    try:
        ntptime.settime()
        print("Saat senkronize edildi.")
    except:
        print("NTP hatasi, saat senkronize edilemedi.")

def get_wake_reason():
    wake = machine.wake_reason()
    if wake == machine.EXT1_WAKE:
        return "button"
    elif wake == machine.TIMER_WAKE:
        return "timer"
    return "power_on"

def check_sleep():
    try:
        res = urequests.get(f'{VPS_URL}/status', timeout=8)
        data = res.json()
        durum = data.get('session_durumu', 'idle')
        res.close()
        if durum == 'day_closed':
            now = time.localtime()
            saat = (now[3] + 3) % 24
            dakika = now[4]
            if saat < 9:
                uyku_saniye = ((9 - saat) * 3600) - (dakika * 60)
            else:
                uyku_saniye = ((24 - saat + 9) * 3600) - (dakika * 60)
            esp32.wake_on_ext1(
                pins=(pins['mola'], pins['devam'], pins['bitir'], pins['hgb']),
                level=esp32.ANY_HIGH
            )
            print(f"Gun kapali. {uyku_saniye} saniye uyku.")
            led_red.value(0); led_yellow.value(0); led_green.value(0)
            ring_off()
            stop()
            machine.deepsleep(uyku_saniye * 1000)
    except Exception as e:
        print(f"Sleep kontrol hatasi: {e}")

def send_command_thread(cmd):
    global sending
    try:
        res = urequests.get(f'{VPS_URL}/command?cmd={cmd}', timeout=8)
        res.close()
        print(f'Gonderildi: {cmd}')
        beep_success()
    except Exception as e:
        print(f'Hata: {cmd} gonderilemedi! {e}')
        beep_error()
        set_led_wifi_error()
    finally:
        sending = False

def send_command(cmd):
    global sending, last_command_time
    now = time.time()
    if sending:
        print("Zaten gonderiyor, atlandi.")
        return
    if now - last_command_time < 1:
        print("Cok hizli, atlandi.")
        return
    last_command_time = now
    sending = True
    _thread.start_new_thread(send_command_thread, (cmd,))

def update_leds():
    global last_known_durum
    try:
        res = urequests.get(f'{VPS_URL}/status', timeout=8)
        data = res.json()
        last_known_durum = data.get('session_durumu', 'idle')
        res.close()
        print(f'Durum: {last_known_durum}')
        led_red.value(0); led_yellow.value(0); led_green.value(0)
        if last_known_durum == 'in_session':
            led_green.value(1)
        elif last_known_durum == 'on_break':
            led_yellow.value(1)
        else:
            led_red.value(1)
        set_ring(last_known_durum)
    except BaseException as e:
        print(f'UPDATE_LEDS HATA: {type(e).__name__}: {e}')


print("Baslaniyor...")
connect_wifi()
sync_time()
dfplayer_init()

wake_reason = get_wake_reason()
print(f"Uyanma sebebi: {wake_reason}")

if wake_reason == "button":
    print("Butonla uyanildi, normal calisma basliyor.")
else:
    check_sleep()

print('Sistem hazir.')

while True:
    now_ms = time.ticks_ms()
    if time.ticks_diff(now_ms, last_ring_tick) >= 500:
        try:
            update_ring()
        except BaseException as e:
            print(f'UPDATE_RING CRASH: {type(e).__name__}: {e}')
        last_ring_tick = now_ms

    wlan = network.WLAN(network.STA_IF)
    if not wlan.isconnected():
        print("WiFi koptu, yeniden baglaniliyor...")
        set_led_wifi_error()
        connect_wifi()

    for name, pin in pins.items():
        current_state = pin.value()
        if current_state == 1 and last_states[name] == 0:
            set_led(name)
            beep_ok()
            send_command(name)
            while pin.value() == 1:
                time.sleep(0.05)
            time.sleep(0.5)
        last_states[name] = current_state

    if (time.time() - last_status_check) > 5:
        try:
            update_leds()
        except BaseException as e:
            print(f'DONGÜ CRASH: {type(e).__name__}: {e}')
        finally:
            last_status_check = time.time()
        if last_known_durum == 'day_closed':
            check_sleep()

    time.sleep(0.05)