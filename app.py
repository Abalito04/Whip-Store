import csv
import hashlib
import hmac
import io
import os
import re
import tempfile
import time
import unicodedata
import uuid
from datetime import datetime, timedelta
from urllib.error import HTTPError
from urllib.parse import urlencode, urlparse
from urllib.request import Request as UrlRequest, urlopen
import base64
import json as _json
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.utils import secure_filename
from flask import Flask, Response, jsonify, redirect, render_template, request, send_file, session
from sqlalchemy import inspect, text

# Cargar variables de archivo .env local si existe (sin pisar variables de Railway/sistema)
_env_file = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
if os.path.isfile(_env_file):
    with open(_env_file, "r", encoding="utf-8") as _ef:
        for _line in _ef:
            _line = _line.strip()
            if _line and not _line.startswith("#") and "=" in _line:
                _k, _v = _line.split("=", 1)
                os.environ.setdefault(_k.strip(), _v.strip().strip('"').strip("'"))
from models import (
    CashMovement,
    CashSession,
    Category,
    Order,
    OrderItem,
    Product,
    ProductVariant,
    StockMovement,
    StoreSetting,
    db,
)
from seed import seed_database

STORE_ORIGIN_CP = "6300"
STORE_CITY = "Santa Rosa, La Pampa"
STORE_WHATSAPP = os.environ.get("WSP_NUMERO", "549295454401").strip()
STORE_INSTAGRAM = "https://www.instagram.com/whip.helmets/"
TRANSFERENCIA_ALIAS = os.environ.get("TRANSFERENCIA_ALIAS", "").strip() or "whipstore.lp"
TRANSFERENCIA_CBU = os.environ.get("TRANSFERENCIA_CBU", "Consultar por WhatsApp").strip()
TRANSFERENCIA_TITULAR = os.environ.get("TRANSFERENCIA_TITULAR", "Whip Helmets Argentina").strip()
TRANSFERENCIA_CUIL = os.environ.get("TRANSFERENCIA_CUIL", "").strip()
TRANSFER_DISCOUNT_PCT = 15

ANDREANI_ENV = os.environ.get("ANDREANI_ENV", "prod").strip().lower()
ANDREANI_BASE_URL = (
    "https://apisqa.andreani.com" if ANDREANI_ENV in ("qa", "sandbox", "test") else "https://apis.andreani.com"
)
ANDREANI_WC_BASE_URL = "https://woocommerce-api-acom.andreani.com"
_ANDREANI_TOKEN_CACHE = {"token": "", "expires_at": 0.0}
_ANDREANI_WC_CACHE = {
    "cred_hash": "",
    "access_token": "",
    "client_type": "pyme",
    "branch_origin": "",
    "contratos": [],
    "expires_at": 0.0,
}
_ANDREANI_QUOTE_CACHE = {}

_CP_AR_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static", "data", "cp_ar.json")
try:
    with open(_CP_AR_PATH, "r", encoding="utf-8") as _cpf:
        _CP_AR_MAP = _json.load(_cpf)
except Exception:
    _CP_AR_MAP = {}


def _lookup_ar_postal_code(cp_str):
    """Devuelve (ciudad, provincia) a partir del Código Postal argentino de 4 dígitos."""
    hit = _CP_AR_MAP.get(cp_str)
    if isinstance(hit, list) and len(hit) == 2:
        return hit[0], hit[1]
    if not cp_str or not cp_str.isdigit():
        return "", ""
    n = int(cp_str)
    if 1000 <= n <= 1499:
        return "CABA", "CABA"
    if (1600 <= n <= 1999) or (2700 <= n <= 2999) or (6000 <= n <= 6199) or (6400 <= n <= 8199):
        return "", "Buenos Aires"
    if 2000 <= n <= 2699 or 3000 <= n <= 3099:
        return "", "Santa Fe"
    if 2800 <= n <= 2899 or 3100 <= n <= 3299:
        return "", "Entre Ríos"
    if 3300 <= n <= 3399:
        return "", "Misiones"
    if 3400 <= n <= 3499:
        return "", "Corrientes"
    if 3500 <= n <= 3599:
        return "", "Chaco"
    if 3600 <= n <= 3699:
        return "", "Formosa"
    if 4000 <= n <= 4199:
        return "", "Tucumán"
    if 4200 <= n <= 4399:
        return "", "Santiago del Estero"
    if 4400 <= n <= 4499:
        return "", "Salta"
    if 4500 <= n <= 4699:
        return "", "Jujuy"
    if 4700 <= n <= 4799:
        return "", "Catamarca"
    if 5000 <= n <= 5299 or 5800 <= n <= 5999:
        return "", "Córdoba"
    if 5300 <= n <= 5399:
        return "", "La Rioja"
    if 5400 <= n <= 5499:
        return "", "San Juan"
    if 5500 <= n <= 5699:
        return "", "Mendoza"
    if 5700 <= n <= 5799:
        return "", "San Luis"
    if 6200 <= n <= 6399 or 8200 <= n <= 8299:
        return "", "La Pampa"
    if 8300 <= n <= 8399:
        return "", "Neuquén"
    if 8400 <= n <= 8599:
        return "", "Río Negro"
    if 9000 <= n <= 9299:
        return "", "Chubut"
    if 9300 <= n <= 9409:
        return "", "Santa Cruz"
    if 9410 <= n <= 9499:
        return "", "Tierra del Fuego"
    return "", ""

# Perfiles de bulto: "small" (antiparras / indumentaria -> escalón mínimo 500 g) vs "helmet" (cascos -> escalón económico 2 kg)
SHIPPING_SPEC_SMALL = {
    "tier": "small",
    "quantity": 1,
    "width": 12.0,
    "height": 3.0,
    "depth": 15.0,
    "kilos": 0.2,
    "volumen": 540,
    "valor_declarado": 5000,
}
SHIPPING_SPEC_HELMET = {
    "tier": "helmet",
    "quantity": 1,
    "width": 18.0,
    "height": 15.0,
    "depth": 20.0,
    "kilos": 1.5,
    "volumen": 5400,
    "valor_declarado": 10000,
}


def _get_store_setting(key, default=""):
    try:
        row = db.session.get(StoreSetting, key)
        return (row.value if row and row.value is not None else default).strip()
    except Exception:
        db.session.rollback()
        return default


def _set_store_setting(key, value):
    row = db.session.get(StoreSetting, key)
    if not row:
        row = StoreSetting(key=key, value=str(value or ""))
        db.session.add(row)
    else:
        row.value = str(value or "")


def _get_configured_andreani_origin_code():
    saved = _get_store_setting("andreani_origin_code", "")
    if saved:
        return saved
    return os.environ.get("ANDREANI_SUCURSAL_ORIGEN", "").strip()


def _format_andreani_branch_item(b):
    if not isinstance(b, dict):
        return None
    code = str(b.get("Codigo") or b.get("codigo") or b.get("code") or "").strip()
    if not code:
        return None
    desc = str(b.get("Descripcion") or b.get("descripcion") or code).strip()
    dir_obj = b.get("Direccion") if isinstance(b.get("Direccion"), dict) else (b.get("direccion") if isinstance(b.get("direccion"), dict) else {})
    calle = str(dir_obj.get("Calle") or dir_obj.get("calle") or "").strip()
    num = str(dir_obj.get("Numero") or dir_obj.get("numero") or "").strip()
    loc = str(dir_obj.get("Localidad") or dir_obj.get("localidad") or "").strip()
    parts = []
    if calle and num:
        parts.append(f"{calle} {num}")
    elif calle:
        parts.append(calle)
    if loc:
        parts.append(loc)
    direccion = ", ".join(parts)
    tipo = str(b.get("Tipo") or b.get("tipo") or "").strip()
    horario = str(b.get("HorarioDeAtencion") or b.get("horarioDeAtencion") or "").strip()
    return {
        "code": code,
        "name": desc,
        "address": direccion,
        "type": tipo,
        "hours": horario,
    }


def _get_andreani_wc_session(credential_id, force_refresh=False):
    now = time.time()
    if (
        not force_refresh
        and _ANDREANI_WC_CACHE["access_token"]
        and _ANDREANI_WC_CACHE["cred_hash"] == credential_id
        and now < _ANDREANI_WC_CACHE["expires_at"]
    ):
        pinned = _get_configured_andreani_origin_code()
        if pinned:
            _ANDREANI_WC_CACHE["branch_origin"] = pinned
        return _ANDREANI_WC_CACHE

    req = UrlRequest(
        f"{ANDREANI_WC_BASE_URL}/api/v1/Login",
        data=b"",
        method="POST",
        headers={
            "Authorization": credential_id,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "WhipStore/1.0 (AndreaniPyme)",
        },
    )
    with urlopen(req, timeout=6) as resp:
        payload = _json.loads(resp.read().decode("utf-8") or "{}")
    info = payload.get("response") if isinstance(payload, dict) else None
    if not isinstance(info, dict) or not info.get("accessToken"):
        raise ValueError("Respuesta de Login Andreani PyME sin accessToken")

    access_token = str(info["accessToken"]).strip()
    raw_ct = str(info.get("clientType") or info.get("tipoCliente") or "pyme").strip().lower()
    client_type = "corporativo" if "corp" in raw_ct else "pyme"

    branch_origin = _get_configured_andreani_origin_code()
    default_branch_origin = ""
    try:
        b_req = UrlRequest(
            f"{ANDREANI_WC_BASE_URL}/api/v1/Branch/default-origin?postalCode={STORE_ORIGIN_CP}",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Auth-Token": access_token,
                "User-Agent": "WhipStore/1.0 (AndreaniPyme)",
            },
        )
        with urlopen(b_req, timeout=4) as b_resp:
            b_json = _json.loads(b_resp.read().decode("utf-8") or "{}")
        b_data = b_json.get("response", b_json) if isinstance(b_json, dict) else b_json
        if isinstance(b_data, dict) and isinstance(b_data.get("data"), (dict, list)):
            b_data = b_data["data"]
        if isinstance(b_data, list) and b_data:
            b_data = b_data[0]
        if isinstance(b_data, dict):
            default_branch_origin = str(b_data.get("Codigo") or b_data.get("codigo") or b_data.get("code") or "").strip()
    except Exception:
        default_branch_origin = ""

    if not branch_origin:
        branch_origin = default_branch_origin

    _ANDREANI_WC_CACHE.update(
        {
            "cred_hash": credential_id,
            "access_token": access_token,
            "client_type": client_type,
            "branch_origin": branch_origin,
            "default_branch_origin": default_branch_origin,
            "contratos": info.get("contratos") if isinstance(info.get("contratos"), list) else [],
            "expires_at": now + 3600 * 4,
        }
    )
    return _ANDREANI_WC_CACHE


def _parse_ar_street_number(address_str):
    addr = str(address_str or "").strip()
    if not addr:
        return "Sin especificar", "0", ""
    m = re.match(r"^(.*?)\s+(\d{1,6})(?:\s+(.*))?$", addr)
    if m:
        return (m.group(1).strip() or addr)[:100], m.group(2).strip()[:12], (m.group(3) or "").strip()[:40]
    return addr[:100], "0", ""


def _create_andreani_wc_shipment(order, dni_override=""):
    """Registra el envío de un pedido web en Andreani PyMEs usando ANDREANI_CREDENTIAL_ID."""
    credential_id = os.environ.get("ANDREANI_CREDENTIAL_ID", "").strip()
    if not credential_id:
        return None, "Falta configurar ANDREANI_CREDENTIAL_ID en Railway / .env."

    dni_digits = re.sub(r"\D", "", str(dni_override or order.customer_dni or ""))
    if len(dni_digits) < 6:
        return None, "Falta el DNI del destinatario (mínimo 6 dígitos) para crear el envío en Andreani."

    cp_dest = re.sub(r"\D", "", str(order.postal_code or ""))[:4]
    if len(cp_dest) < 4:
        return None, "El pedido no tiene un Código Postal válido de 4 dígitos."

    is_sucursal = (order.shipping_option or "").upper() == "ANDREANI_SUCURSAL"
    full_name = str(order.customer_name or "Cliente").strip()
    name_parts = full_name.split()
    first_name = name_parts[0] if name_parts else "Cliente"
    last_name = " ".join(name_parts[1:]) if len(name_parts) > 1 else first_name
    street, number, floor = _parse_ar_street_number(order.shipping_address)

    # Resolver perfil de bulto (small vs helmet)
    v_qty = {it.variant_id: it.quantity for it in order.items if it.variant_id}
    spec = _resolve_shipping_spec_from_variants(v_qty) if v_qty else dict(SHIPPING_SPEC_HELMET)
    qty = max(1, int(spec.get("quantity") or 1))
    unit_price = max(1000, int(round(float(spec.get("valor_declarado") or 10000) / qty)))
    first_sku = ""
    for it in order.items:
        if it.variant_id:
            v_obj = db.session.get(ProductVariant, it.variant_id)
            if v_obj and v_obj.sku:
                first_sku = str(v_obj.sku).strip()[:60]
                break
    remito_val = (
        f"{order.order_number}-R{int(time.time()) % 1000}"
        if (order.andreani_pedido_id or "").strip()
        else str(order.order_number)
    )

    last_err = None
    for attempt in range(2):
        try:
            sess = _get_andreani_wc_session(credential_id, force_refresh=(attempt > 0))
        except Exception as exc:
            last_err = f"Error autenticando con Andreani: {exc}"
            break
        contratos = sess.get("contratos") or []

        # Elegir contrato según modalidad (Sucursal vs Estándar/Domicilio)
        chosen_contract = None
        for c_obj in contratos:
            if not isinstance(c_obj, dict):
                continue
            modo = str(c_obj.get("modoDeEntregaNombre") or "").strip().lower()
            if is_sucursal and "sucursal" in modo:
                chosen_contract = c_obj
                break
            if not is_sucursal and ("estándar" in modo or "estandar" in modo or "domicilio" in modo):
                chosen_contract = c_obj
                break
        if not chosen_contract and contratos:
            chosen_contract = contratos[0]
        if not chosen_contract or not chosen_contract.get("id"):
            return None, "Tu cuenta de Andreani no devolvió un contrato activo para esta modalidad."

        code_branch_dest = ""
        if is_sucursal:
            try:
                br_req = UrlRequest(
                    f"{ANDREANI_WC_BASE_URL}/api/v1/Branch?postalCode={cp_dest}",
                    headers={
                        "Content-Type": "application/json",
                        "Accept": "application/json",
                        "X-Auth-Token": sess["access_token"],
                        "User-Agent": "WhipStore/1.0 (AndreaniPyme)",
                    },
                )
                with urlopen(br_req, timeout=6) as br_resp:
                    br_json = _json.loads(br_resp.read().decode("utf-8") or "{}")
                branches = ((br_json.get("response") or {}) if isinstance(br_json, dict) else {}).get("data") or []
                if isinstance(branches, list) and branches and isinstance(branches[0], dict):
                    code_branch_dest = str(
                        branches[0].get("Codigo") or branches[0].get("codigo") or branches[0].get("code") or ""
                    ).strip()
            except Exception as exc:
                print(f"Aviso buscando sucursal Andreani destino CP {cp_dest}: {exc}")

        origin_obj = {"postal_code": STORE_ORIGIN_CP}
        eff_branch_origin = _get_configured_andreani_origin_code() or sess.get("branch_origin") or sess.get("default_branch_origin") or ""
        if eff_branch_origin:
            origin_obj["code_branch"] = eff_branch_origin

        endpoint_path = (
            "/api/v1/Corporative/ShippingRegistration"
            if sess["client_type"] == "corporativo"
            else "/api/v1/Pyme/ShippingRegistration"
        )
        body_dict = {
            "contract": {"id_contract": chosen_contract["id"]},
            "price_shipment": float(order.shipping_cost or 0),
            "origin": origin_obj,
            "destination": {
                "street": street,
                "number": number,
                "floor": floor,
                "postal_code": cp_dest,
                "locality": str(order.city or "").strip()[:80],
                "code_branch": code_branch_dest,
            },
            "recipient": {
                "name": first_name[:60],
                "last_name": last_name[:60],
                "phone_number": re.sub(r"[^\d+]", "", str(order.customer_phone or ""))[:25] or "2954544001",
                "dni": dni_digits[:15],
                "email": str(order.customer_email or "").strip()[:100],
            },
            "products": [
                {
                    "price": float(unit_price),
                    "quantity": qty,
                    "kgrams": round(max(0.2, float(spec.get("kilos") or 1.5)), 3),
                    "width": float(spec.get("width") or 18.0),
                    "depth": float(spec.get("depth") or 20.0),
                    "height": float(spec.get("height") or 15.0),
                    "sku": first_sku,
                }
            ],
            "force_bigger": False,
            "email_merchant": os.environ.get("ADMIN_EMAIL", "admin@whip-helmets.com.ar").strip(),
            "remito": remito_val,
        }

        req = UrlRequest(
            f"{ANDREANI_WC_BASE_URL}{endpoint_path}",
            data=_json.dumps(body_dict).encode("utf-8"),
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Auth-Token": sess["access_token"],
                "User-Agent": "WhipStore/1.0 (AndreaniPyme)",
            },
        )
        try:
            with urlopen(req, timeout=12) as resp:
                payload = _json.loads(resp.read().decode("utf-8") or "{}")
            resp_data = payload.get("response") if isinstance(payload, dict) else {}
            if not isinstance(resp_data, dict):
                resp_data = {}
            pedido_id = str(
                resp_data.get("pedidoId")
                or resp_data.get("numeroAndreani")
                or resp_data.get("numeroInterno")
                or ""
            ).strip()
            if not pedido_id:
                return None, f"Andreani no devolvió un ID de envío válido: {str(payload)[:180]}"
            return {
                "pedido_id": pedido_id,
                "numero_interno": str(resp_data.get("numeroInterno") or "").strip(),
                "panel_url": (
                    "https://corporativo.andreani.com/historial"
                    if sess["client_type"] == "corporativo"
                    else "https://pymes.andreani.com/ver-envios?tab=integraciones"
                ),
            }, None
        except HTTPError as http_err:
            err_body = ""
            try:
                err_body = http_err.read().decode("utf-8", "ignore")
            except Exception:
                pass
            if http_err.code == 401 and attempt == 0:
                last_err = f"HTTP 401: {err_body[:160]}"
                continue
            return None, f"Andreani rechazó el alta ({http_err.code}): {err_body[:200]}"
        except Exception as exc:
            last_err = str(exc)
            break

    return None, f"Error conectando con Andreani: {last_err}"


def _fetch_andreani_wc_rates(cp_str, credential_id, spec=None):
    """Cotiza en tiempo real contra Andreani Emprendedores y PyMEs usando el Credential ID de WooCommerce."""
    sp = spec or SHIPPING_SPEC_HELMET
    qty = max(1, int(sp.get("quantity") or 1))
    unit_price = max(1000, int(round(float(sp.get("valor_declarado") or 5000) / qty)))
    width = float(sp.get("width") or 29.0)
    height = float(sp.get("height") or 29.0)
    depth = float(sp.get("depth") or 38.0)
    grams = max(200, int(round(float(sp.get("kilos") or 1.8) * 1000)))

    for attempt in range(2):
        sess = _get_andreani_wc_session(credential_id, force_refresh=(attempt > 0))
        endpoint_path = (
            "/api/v1/Corporative/rates" if sess["client_type"] == "corporativo" else "/api/v1/Pyme/rates"
        )
        body_dict = {
            "postal_code_origin": STORE_ORIGIN_CP,
            "postal_code_destination": cp_str,
            "force_bigger": False,
            "products": [
                {
                    "quantity": qty,
                    "price": unit_price,
                    "dimensions": {
                        "width": width,
                        "height": height,
                        "depth": depth,
                        "grams": grams,
                    },
                }
            ],
        }
        eff_branch_origin = _get_configured_andreani_origin_code() or sess.get("branch_origin") or sess.get("default_branch_origin") or ""
        if eff_branch_origin:
            body_dict["branch_code_origin"] = eff_branch_origin

        req = UrlRequest(
            f"{ANDREANI_WC_BASE_URL}{endpoint_path}",
            data=_json.dumps(body_dict).encode("utf-8"),
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Auth-Token": sess["access_token"],
                "User-Agent": "WhipStore/1.0 (AndreaniPyme)",
            },
        )
        try:
            with urlopen(req, timeout=6) as resp:
                payload = _json.loads(resp.read().decode("utf-8") or "{}")
            break
        except HTTPError as http_err:
            if http_err.code == 401 and attempt == 0:
                continue
            raise

    rates = ((payload.get("response") or {}) if isinstance(payload, dict) else {}).get("rates") or []
    if not isinstance(rates, list) or not rates:
        return None

    parsed = {}
    for r in rates:
        if not isinstance(r, dict) or r.get("total") is None:
            continue
        code = str(r.get("code") or "").strip().lower()
        price_val = round(float(r["total"]))
        if price_val <= 0:
            continue
        if "sucursal" in code:
            parsed["sucursal"] = price_val
        elif code in ("estándar", "estandar", "domicilio", "bigger"):
            parsed.setdefault("domicilio", price_val)
        elif "hoy" in code or "urgente" in code:
            parsed["urgente"] = price_val
    return parsed or None


def _get_andreani_token():
    user = os.environ.get("ANDREANI_USER", "").strip()
    pwd = os.environ.get("ANDREANI_PASSWORD", "").strip()
    if not user or not pwd:
        return ""
    now = time.time()
    if _ANDREANI_TOKEN_CACHE["token"] and now < _ANDREANI_TOKEN_CACHE["expires_at"]:
        return _ANDREANI_TOKEN_CACHE["token"]
    try:
        cred = base64.b64encode(f"{user}:{pwd}".encode("utf-8")).decode("ascii")
        req = UrlRequest(f"{ANDREANI_BASE_URL}/login", headers={"Authorization": f"Basic {cred}"})
        with urlopen(req, timeout=4) as resp:
            tok = resp.headers.get("x-authorization-token") or ""
            if not tok:
                body = _json.loads(resp.read().decode("utf-8") or "{}")
                tok = str(body.get("token") or "")
            if tok:
                _ANDREANI_TOKEN_CACHE["token"] = tok
                _ANDREANI_TOKEN_CACHE["expires_at"] = now + 3600 * 12
                return tok
    except Exception as exc:
        print(f"Aviso autenticando Andreani API: {exc}")
    return ""


def _fetch_andreani_live_tariff(cp_str, contrato, cliente, kilos=2.0, volumen=31000, valor_declarado=180000):
    params = urlencode(
        {
            "cpDestino": cp_str,
            "contrato": contrato,
            "cliente": cliente,
            "bultos[0][kilos]": kilos,
            "bultos[0][volumen]": volumen,
            "bultos[0][valorDeclarado]": int(valor_declarado),
        }
    )
    headers = {"Accept": "application/json"}
    tok = _get_andreani_token()
    if tok:
        headers["x-authorization-token"] = tok
    req = UrlRequest(f"{ANDREANI_BASE_URL}/v1/tarifas?{params}", headers=headers)
    with urlopen(req, timeout=4) as resp:
        payload = _json.loads(resp.read().decode("utf-8") or "{}")
    con_iva = payload.get("tarifaConIva") or {}
    total_raw = con_iva.get("total")
    if total_raw is not None:
        val = round(float(str(total_raw).replace(",", ".")))
        if val > 0:
            return val
    return None


def _resolve_shipping_spec_for_product(product):
    if not product:
        return dict(SHIPPING_SPEC_HELMET)
    cat_slug = (product.category.slug if product.category else "").strip().lower()
    if cat_slug in ("antiparras", "indumentaria"):
        return dict(SHIPPING_SPEC_SMALL)
    return dict(SHIPPING_SPEC_HELMET)


def _resolve_shipping_spec_from_variants(variant_qty_map):
    if not variant_qty_map:
        return dict(SHIPPING_SPEC_HELMET)
    variants = ProductVariant.query.filter(ProductVariant.id.in_(sorted(variant_qty_map.keys()))).all()
    if not variants:
        return dict(SHIPPING_SPEC_HELMET)

    helmet_units = 0
    has_only_small = True
    for v in variants:
        if not v.product:
            continue
        qty = max(1, int(variant_qty_map.get(v.id, 1)))
        cat_slug = (v.product.category.slug if v.product.category else "").strip().lower()
        if cat_slug not in ("antiparras", "indumentaria"):
            has_only_small = False
            helmet_units += qty

    if has_only_small:
        return dict(SHIPPING_SPEC_SMALL)

    spec = dict(SHIPPING_SPEC_HELMET)
    spec["quantity"] = max(1, helmet_units)
    spec["valor_declarado"] = 10000 * spec["quantity"]
    return spec


def calculate_andreani_quotes(postal_code, spec=None):
    """Cotizador de envíos Andreani desde Santa Rosa, La Pampa (CP 6300), diferenciando paquete chico vs casco."""
    cp_digits = re.sub(r"\D", "", str(postal_code or ""))
    if len(cp_digits) < 4:
        return None
    cp_str = cp_digits[:4]
    cp_num = int(cp_str)

    sp = dict(spec or SHIPPING_SPEC_HELMET)
    is_small = sp.get("tier") == "small"
    qty = max(1, int(sp.get("quantity") or 1))
    kilos = float(sp.get("kilos") or (0.2 if is_small else 1.5)) * qty
    volumen = int(sp.get("volumen") or (540 if is_small else 5400)) * qty
    valor_declarado = int(sp.get("valor_declarado") or (5000 if is_small else 10000))

    now_ts = time.time()
    cache_key = (
        cp_str,
        sp.get("tier", "helmet"),
        qty,
        valor_declarado,
        bool(os.environ.get("ANDREANI_CREDENTIAL_ID", "").strip()),
        bool(os.environ.get("ANDREANI_CLIENTE", "").strip()),
    )
    cached_entry = _ANDREANI_QUOTE_CACHE.get(cache_key)
    if cached_entry and now_ts < cached_entry["expires_at"]:
        return dict(cached_entry["data"])

    if cp_num == 6300:
        zone = "Local (Santa Rosa, La Pampa)"
        suc, dom, urg = (5200, 7200, None) if is_small else (6900, 9400, None)
        eta_suc, eta_dom, eta_urg = "1 a 2 días hábiles", "1 a 2 días hábiles", ""
    elif (6000 <= cp_num <= 6999) or (8000 <= cp_num <= 8399) or (5700 <= cp_num <= 5999):
        zone = "Regional (La Pampa y alrededores)"
        suc, dom, urg = (6800, 9200, 12900) if is_small else (8800, 11800, 16400)
        eta_suc, eta_dom, eta_urg = "2 a 4 días hábiles", "2 a 4 días hábiles", "1 a 3 días hábiles"
    elif (1000 <= cp_num <= 3299) or (5000 <= cp_num <= 5699) or (7000 <= cp_num <= 7699):
        zone = "Nacional Centro (Bs. As. / CABA / Cba / Sta Fe / Mza)"
        suc, dom, urg = (8200, 11200, 15200) if is_small else (10500, 14200, 19400)
        eta_suc, eta_dom, eta_urg = "2 a 5 días hábiles", "3 a 5 días hábiles", "2 a 3 días hábiles"
    else:
        zone = "Nacional Larga Distancia (Patagonia / NOA / NEA)"
        suc, dom, urg = (10200, 13500, 18500) if is_small else (12900, 16900, 23400)
        eta_suc, eta_dom, eta_urg = "4 a 7 días hábiles", "5 a 7 días hábiles", "3 a 5 días hábiles"

    credential_id = os.environ.get("ANDREANI_CREDENTIAL_ID", "").strip()
    cliente = os.environ.get("ANDREANI_CLIENTE", "").strip()
    contrato_dom = os.environ.get("ANDREANI_CONTRATO_DOMICILIO", "").strip()
    contrato_suc = os.environ.get("ANDREANI_CONTRATO_SUCURSAL", "").strip()

    live_used = False
    if credential_id:
        try:
            wc_rates = _fetch_andreani_wc_rates(cp_str, credential_id, spec=sp)
            if wc_rates:
                if wc_rates.get("sucursal"):
                    suc = wc_rates["sucursal"]
                if wc_rates.get("domicilio"):
                    dom = wc_rates["domicilio"]
                urg = wc_rates.get("urgente")
                live_used = True
        except Exception as exc:
            print(f"Aviso cotizando Andreani PyME (Credential ID) CP {cp_str}: {exc}")

    if not live_used and cliente and (contrato_dom or contrato_suc):
        if contrato_suc:
            try:
                live_suc = _fetch_andreani_live_tariff(cp_str, contrato_suc, cliente, kilos, volumen, valor_declarado)
                if live_suc:
                    suc = live_suc
                    live_used = True
            except Exception as exc:
                print(f"Aviso cotizando sucursal Andreani CP {cp_str}: {exc}")
        if contrato_dom:
            try:
                live_dom = _fetch_andreani_live_tariff(cp_str, contrato_dom, cliente, kilos, volumen, valor_declarado)
                if live_dom:
                    dom = live_dom
                    live_used = True
                    urg = None
            except Exception as exc:
                print(f"Aviso cotizando domicilio Andreani CP {cp_str}: {exc}")

    options = [
        {
            "code": "ANDREANI_SUCURSAL",
            "name": "Andreani — Envío a Sucursal",
            "eta": eta_suc,
            "price": suc,
        },
        {
            "code": "ANDREANI_DOMICILIO",
            "name": "Andreani — Envío Estándar a Domicilio",
            "eta": eta_dom,
            "price": dom,
        },
    ]
    if urg is not None:
        options.append(
            {
                "code": "ANDREANI_URGENTE",
                "name": "Andreani — Envío Prioritario a Domicilio",
                "eta": eta_urg or "Entrega prioritaria",
                "price": urg,
            }
        )
    options.append(
        {
            "code": "RETIRO_LOCAL",
            "name": "Retiro en Local — Santa Rosa, La Pampa",
            "eta": "Coordinamos horario por WhatsApp",
            "price": 0,
        }
    )
    city_name, prov_name = _lookup_ar_postal_code(cp_str)
    result = {
        "origin": f"{STORE_CITY} (CP {STORE_ORIGIN_CP})",
        "postal_code": cp_str,
        "city": city_name,
        "province": prov_name,
        "zone": zone,
        "package_tier": sp.get("tier", "helmet"),
        "live_api": live_used,
        "options": options,
    }
    _ANDREANI_QUOTE_CACHE[cache_key] = {"data": result, "expires_at": now_ts + 600}
    return dict(result)

app = Flask(__name__)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.secret_key = os.environ.get("SECRET_KEY", "whip-store-dev-secret-2026")
app.config["MAX_CONTENT_LENGTH"] = 10 * 1024 * 1024  # 10 MB máx. por subida
app.config["TEMPLATES_AUTO_RELOAD"] = True
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = bool(os.environ.get("RAILWAY_ENVIRONMENT"))
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(hours=12)

ORDER_RESERVATION_HOURS = int(os.environ.get("ORDER_RESERVATION_HOURS", "24"))
CHECKOUT_TIMEOUT_SECONDS = int(os.environ.get("CHECKOUT_TIMEOUT_SECONDS", "600"))
CHECKOUT_GRACE_SECONDS = 30
_LAST_EXPIRY_CHECK_TS = 0.0


@app.after_request
def add_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if os.environ.get("RAILWAY_ENVIRONMENT") or request.is_secure:
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    if request.path.startswith("/cdn-img/") and response.status_code in (200, 304):
        response.headers.pop("Set-Cookie", None)
        response.headers.pop("Vary", None)
    return response

# Base de datos: usa SQLite local en desarrollo y DATABASE_URL automáticamente en Railway
if os.environ.get("RAILWAY_ENVIRONMENT") or os.environ.get("WHIP_DATABASE_URL"):
    db_url = os.environ.get("WHIP_DATABASE_URL") or os.environ.get("DATABASE_URL", "sqlite:///whip_store.db")
else:
    db_url = "sqlite:///whip_store.db"

if db_url.startswith("postgres://"):
    db_url = db_url.replace("postgres://", "postgresql://", 1)

app.config["SQLALCHEMY_DATABASE_URI"] = db_url
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False

db.init_app(app)


def ensure_schema_updates():
    """Agrega columnas nuevas a tablas existentes sin perder datos (SQLite / PostgreSQL)."""
    inspector = inspect(db.engine)
    tables = inspector.get_table_names()
    if "orders" in tables:
        existing_cols = {c["name"] for c in inspector.get_columns("orders")}
        if "channel" not in existing_cols:
            db.session.execute(text("ALTER TABLE orders ADD COLUMN channel VARCHAR(20) DEFAULT 'WEB'"))
        if "notes" not in existing_cols:
            db.session.execute(text("ALTER TABLE orders ADD COLUMN notes VARCHAR(255) DEFAULT ''"))
        if "mp_payment_id" not in existing_cols:
            db.session.execute(text("ALTER TABLE orders ADD COLUMN mp_payment_id VARCHAR(100) DEFAULT ''"))
        if "stock_deducted" not in existing_cols:
            db.session.execute(text("ALTER TABLE orders ADD COLUMN stock_deducted BOOLEAN DEFAULT TRUE"))
        if "customer_dni" not in existing_cols:
            db.session.execute(text("ALTER TABLE orders ADD COLUMN customer_dni VARCHAR(30) DEFAULT ''"))
        if "shipping_option" not in existing_cols:
            db.session.execute(text("ALTER TABLE orders ADD COLUMN shipping_option VARCHAR(40) DEFAULT ''"))
        if "andreani_pedido_id" not in existing_cols:
            db.session.execute(text("ALTER TABLE orders ADD COLUMN andreani_pedido_id VARCHAR(100) DEFAULT ''"))
    if "products" in tables:
        prod_cols = {c["name"] for c in inspector.get_columns("products")}
        if "cash_price" not in prod_cols:
            db.session.execute(text("ALTER TABLE products ADD COLUMN cash_price INTEGER"))
        if "local_list_price" not in prod_cols:
            db.session.execute(text("ALTER TABLE products ADD COLUMN local_list_price INTEGER"))
        if "is_outlet" not in prod_cols:
            db.session.execute(text("ALTER TABLE products ADD COLUMN is_outlet BOOLEAN DEFAULT FALSE"))
        if "subcategory" not in prod_cols:
            db.session.execute(text("ALTER TABLE products ADD COLUMN subcategory VARCHAR(40) DEFAULT ''"))
        if "color_images_json" not in prod_cols:
            db.session.execute(text("ALTER TABLE products ADD COLUMN color_images_json JSON"))
    if "categories" in tables:
        db.session.execute(text("UPDATE categories SET name = 'Gafas / Antiparras' WHERE slug = 'antiparras'"))
        db.session.execute(
            text(
                "UPDATE categories SET image_url = '/static/images/banner2.png' "
                "WHERE slug IN ('cascos', 'indumentaria', 'antiparras')"
            )
        )
    db.session.commit()


def record_stock_movement(variant, delta, movement_type, reason="", order_id=None):
    db.session.add(
        StockMovement(
            variant_id=variant.id,
            order_id=order_id,
            product_name=variant.product.name if variant.product else "Producto",
            variant_label=f"Talle {variant.size} · {variant.color}",
            sku=variant.sku,
            movement_type=movement_type,
            quantity_delta=delta,
            stock_after=variant.stock,
            reason=reason,
        )
    )


with app.app_context():
    db.create_all()
    ensure_schema_updates()
    seed_database()


@app.template_filter("ars")
def format_ars(value):
    try:
        val = float(value)
        neg = "-" if val < 0 else ""
        total_cents = int(round(abs(val) * 100))
        cents = total_cents % 100
        int_part = total_cents // 100
        int_fmt = f"{int_part:,}".replace(",", ".")
        if cents > 0:
            return f"{neg}$ {int_fmt},{cents:02d}"
        return f"{neg}$ {int_fmt}"
    except Exception:
        return "$ 0"


_CLD_CACHE_DIR = os.path.join(tempfile.gettempdir(), "whip_cld_cache")
_CLD_ALLOWED_WIDTHS = (480, 1000)


def _allowed_cloudinary_clouds():
    clouds = {"ddowcuhlu"}
    env_cld = os.environ.get("CLOUDINARY_CLOUD_NAME", "").strip().lower()
    if env_cld:
        clouds.add(env_cld)
    return clouds


def _strip_cloudinary_transforms(rest):
    clean = str(rest or "").split("?", 1)[0].split("#", 1)[0].lstrip("/")
    while "/" in clean:
        first_seg, rem = clean.split("/", 1)
        if "," in first_seg or re.match(r"^(?:f_|q_|w_|h_|c_|dpr_|ar_|e_|g_|fl_)", first_seg):
            clean = rem
        else:
            break
    return clean


def optimize_cloudinary_url(url, width=480, fmt="webp"):
    u = str(url or "").strip()
    if not u:
        return u
    try:
        w = 1000 if int(width or 480) >= 800 else 480
    except (TypeError, ValueError):
        w = 480
    ext = "jpg" if str(fmt or "webp").strip().lower() in ("jpg", "jpeg") else "webp"

    m_proxy = re.match(
        r"^(?:https?://[^/]+)?/cdn-img/\d+/([a-z0-9_-]{2,40})/(.+?)\.(?:webp|jpg)$",
        u,
        re.IGNORECASE,
    )
    if m_proxy:
        cloud = m_proxy.group(1).lower()
        orig_rest = m_proxy.group(2)
        if ".." not in orig_rest and re.match(r"^[A-Za-z0-9_./%-]+$", orig_rest):
            return f"/cdn-img/{w}/{cloud}/{orig_rest}.{ext}"
        return u

    m_cld = re.match(
        r"^https?://res\.cloudinary\.com/([a-z0-9_-]{2,40})/image/upload/(.+)$",
        u,
        re.IGNORECASE,
    )
    if not m_cld:
        return u
    cloud = m_cld.group(1).lower()
    if cloud not in _allowed_cloudinary_clouds():
        return u
    rest = _strip_cloudinary_transforms(m_cld.group(2))
    if not rest or ".." in rest or "://" in rest or not re.match(r"^[A-Za-z0-9_./%-]+$", rest):
        return u
    return f"/cdn-img/{w}/{cloud}/{rest}.{ext}"


@app.template_filter("cld")
def cld_filter(url, width=480, fmt="webp"):
    return optimize_cloudinary_url(url, width=width, fmt=fmt)


def _build_cdn_img_response(data, mimetype, cache_hit):
    resp = Response(data, status=200, mimetype=mimetype)
    resp.headers["Cache-Control"] = "public, max-age=31536000, s-maxage=31536000, immutable"
    resp.headers["CDN-Cache-Control"] = "public, max-age=31536000, immutable"
    resp.headers["X-Whip-Img-Cache"] = cache_hit
    resp.set_etag(hashlib.md5(data).hexdigest())
    resp.make_conditional(request)
    resp.headers.pop("Set-Cookie", None)
    resp.headers.pop("Vary", None)
    return resp


@app.route("/cdn-img/<int:width>/<path:cld_path>")
def cdn_cloudinary_proxy(width, cld_path):
    """Sirve imágenes de Cloudinary con caché local en disco y headers inmutables para Cloudflare Edge CDN."""
    if width not in _CLD_ALLOWED_WIDTHS:
        return Response("Invalid width", status=400, headers={"Cache-Control": "no-store"})

    raw_path = str(cld_path or "").strip().lstrip("/")
    if raw_path.endswith(".webp"):
        fmt, mimetype, inner = "webp", "image/webp", raw_path[:-5]
    elif raw_path.endswith(".jpg"):
        fmt, mimetype, inner = "jpg", "image/jpeg", raw_path[:-4]
    else:
        return Response("Unsupported format", status=404, headers={"Cache-Control": "no-store"})

    if "/" not in inner:
        return Response("Invalid image path", status=400, headers={"Cache-Control": "no-store"})

    cloud, orig_rest = inner.split("/", 1)
    cloud = cloud.lower()
    if not re.match(r"^[a-z0-9_-]{2,40}$", cloud) or cloud not in _allowed_cloudinary_clouds():
        return Response("Forbidden cloud", status=403, headers={"Cache-Control": "no-store"})

    if (
        not orig_rest
        or ".." in orig_rest
        or "://" in orig_rest
        or "\\" in orig_rest
        or orig_rest.startswith("/")
        or not re.match(r"^[A-Za-z0-9_./%-]+$", orig_rest)
    ):
        return Response("Invalid asset path", status=400, headers={"Cache-Control": "no-store"})

    cache_hash = hashlib.sha256(f"{width}:{fmt}:{cloud}:{orig_rest}".encode("utf-8")).hexdigest()
    cache_file = os.path.join(_CLD_CACHE_DIR, f"{cache_hash}.{fmt}")

    if os.path.isfile(cache_file):
        try:
            with open(cache_file, "rb") as f:
                cached_bytes = f.read()
            if cached_bytes:
                return _build_cdn_img_response(cached_bytes, mimetype, "HIT-DISK")
        except OSError:
            pass

    upstream_url = f"https://res.cloudinary.com/{cloud}/image/upload/f_{fmt},q_auto,w_{width}/{orig_rest}"
    fallback_url = f"https://res.cloudinary.com/{cloud}/image/upload/f_auto,q_auto,w_{width}/{orig_rest}"
    try:
        req = UrlRequest(
            upstream_url,
            headers={
                "User-Agent": "WhipStore-CDNProxy/1.0",
                "Accept": mimetype,
            },
        )
        with urlopen(req, timeout=12) as up_resp:
            img_bytes = up_resp.read(15 * 1024 * 1024 + 1)
        if not img_bytes or len(img_bytes) > 15 * 1024 * 1024:
            resp = redirect(fallback_url, code=302)
            resp.headers["Cache-Control"] = "no-store"
            return resp
    except HTTPError as exc:
        if exc.code == 404:
            return Response(b"", status=404, headers={"Cache-Control": "public, max-age=300"})
        resp = redirect(fallback_url, code=302)
        resp.headers["Cache-Control"] = "no-store"
        return resp
    except Exception:
        resp = redirect(fallback_url, code=302)
        resp.headers["Cache-Control"] = "no-store"
        return resp

    tmp_file = f"{cache_file}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        os.makedirs(_CLD_CACHE_DIR, exist_ok=True)
        with open(tmp_file, "wb") as f:
            f.write(img_bytes)
        os.replace(tmp_file, cache_file)
    except OSError:
        try:
            if os.path.exists(tmp_file):
                os.remove(tmp_file)
        except OSError:
            pass

    return _build_cdn_img_response(img_bytes, mimetype, "MISS")


def _site_base_url():
    env_url = os.environ.get("BASE_URL", "").strip().rstrip("/")
    if env_url:
        return env_url
    try:
        return request.url_root.rstrip("/")
    except RuntimeError:
        return ""


@app.context_processor
def inject_globals():
    return {
        "SITE_URL": _site_base_url(),
        "TRANSFER_DISCOUNT_PCT": TRANSFER_DISCOUNT_PCT,
        "STORE_CITY": STORE_CITY,
        "STORE_WHATSAPP": os.environ.get("WSP_NUMERO", STORE_WHATSAPP).strip(),
        "STORE_INSTAGRAM": STORE_INSTAGRAM,
        "TRANSFERENCIA_ALIAS": os.environ.get("TRANSFERENCIA_ALIAS", "").strip() or TRANSFERENCIA_ALIAS,
        "TRANSFERENCIA_CBU": os.environ.get("TRANSFERENCIA_CBU", TRANSFERENCIA_CBU).strip(),
        "TRANSFERENCIA_TITULAR": os.environ.get("TRANSFERENCIA_TITULAR", TRANSFERENCIA_TITULAR).strip(),
        "TRANSFERENCIA_CUIL": os.environ.get("TRANSFERENCIA_CUIL", TRANSFERENCIA_CUIL).strip(),
        "MP_PUBLIC_KEY": os.environ.get("MP_PUBLIC_KEY", "").strip(),
    }


# ---------------------------------------------------------------------------
# RUTAS STOREFRONT (HTML) + SEO (robots.txt / sitemap.xml)
# ---------------------------------------------------------------------------


@app.route("/favicon.ico")
def favicon():
    return app.send_static_file("favicon.ico")


@app.route("/robots.txt")
def robots_txt():
    base = _site_base_url()
    lines = [
        "User-agent: *",
        "Allow: /",
        "Disallow: /pos",
        "Disallow: /admin",
        "Disallow: /checkout",
        "Disallow: /pago/",
        "Disallow: /api/",
        "",
        f"Sitemap: {base}/sitemap.xml",
    ]
    return Response("\n".join(lines) + "\n", mimetype="text/plain")


@app.route("/sitemap.xml")
def sitemap_xml():
    from xml.sax.saxutils import escape as xml_esc

    base = _site_base_url()
    today = (datetime.utcnow() - timedelta(hours=3)).strftime("%Y-%m-%d")
    urls = [
        (f"{base}/", today, "daily", "1.0"),
        (f"{base}/categoria/cascos", today, "daily", "0.8"),
        (f"{base}/categoria/indumentaria", today, "daily", "0.8"),
        (f"{base}/categoria/indumentaria-competicion", today, "daily", "0.7"),
        (f"{base}/categoria/indumentaria-casual", today, "daily", "0.7"),
        (f"{base}/categoria/antiparras", today, "daily", "0.8"),
        (f"{base}/categoria/outlet", today, "daily", "0.8"),
        (f"{base}/legales", today, "monthly", "0.3"),
    ]
    active_products = [p for p in Product.query.filter_by(is_active=True).all() if p.total_stock > 0]
    for p in active_products:
        lastmod = (p.created_at - timedelta(hours=3)).strftime("%Y-%m-%d") if getattr(p, "created_at", None) else today
        urls.append((f"{base}/producto/{p.slug}", lastmod, "daily", "0.9"))

    xml_items = "".join(
        f"<url><loc>{xml_esc(loc)}</loc><lastmod>{lm}</lastmod><changefreq>{cf}</changefreq><priority>{pr}</priority></url>"
        for loc, lm, cf, pr in urls
    )
    xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        f"{xml_items}"
        "</urlset>"
    )
    return Response(xml, mimetype="application/xml")


@app.route("/")
def home():
    cat_order = {"cascos": 0, "indumentaria": 1, "antiparras": 2, "accesorios": 3}
    active_products = [p for p in Product.query.filter_by(is_active=True).all() if p.total_stock > 0]
    active_products.sort(
        key=lambda p: (
            1 if p.is_outlet else 0,  # Nuevos primero, Outlet después
            cat_order.get(p.category.slug if p.category else "", 9),  # Cascos -> Indumentaria -> Gafas/Antiparras
            0 if p.is_featured else 1,
            p.id,
        )
    )
    featured_products = [p for p in active_products if p.is_featured][:8]
    all_cats = Category.query.all()
    categories = sorted(
        [c for c in all_cats if c.slug in ("cascos", "indumentaria", "antiparras")],
        key=lambda c: cat_order.get(c.slug, 9),
    )
    brands = sorted(list({p.brand for p in active_products}))
    return render_template(
        "index.html",
        featured_products=featured_products,
        products=active_products,
        categories=categories,
        brands=brands,
    )


@app.route("/categoria/<slug>")
def categoria(slug):
    meta_map = {
        "cascos": ("Cascos", ""),
        "antiparras": ("Gafas / Antiparras", ""),
        "indumentaria": ("Indumentaria", ""),
        "indumentaria-casual": ("Indumentaria · Casual / Informal", ""),
        "indumentaria-competicion": ("Indumentaria · Competición", ""),
        "accesorios": ("Accesorios", ""),
        "outlet": ("Outlet", ""),
    }
    title, subtitle = meta_map.get(slug, ("Catálogo", ""))

    query = Product.query.filter_by(is_active=True)
    if slug == "outlet":
        query = query.filter(Product.is_outlet.is_(True))
    elif slug in ("indumentaria-casual", "indumentaria-competicion"):
        sub_val = "casual" if slug == "indumentaria-casual" else "competicion"
        cat = Category.query.filter_by(slug="indumentaria").first()
        if cat:
            query = query.filter_by(category_id=cat.id, subcategory=sub_val)
        else:
            query = query.filter(False)
    elif slug == "ofertas":
        query = query.filter(Product.compare_at_price.isnot(None), Product.compare_at_price > Product.price)
    elif slug != "todos":
        cat = Category.query.filter_by(slug=slug).first()
        if cat:
            query = query.filter_by(category_id=cat.id)
        else:
            query = query.filter(False)

    base_products = [p for p in query.all() if p.total_stock > 0]
    brands = sorted(list({p.brand for p in base_products}))
    sizes = sorted(
        list({v.size for p in base_products for v in p.variants if v.stock > 0}),
        key=lambda s: ["XS", "S", "M", "L", "XL", "XXL", "Único"].index(s)
        if s in ["XS", "S", "M", "L", "XL", "XXL", "Único"]
        else 99,
    )

    brand_filter = request.args.get("marca", "")
    size_filter = request.args.get("talle", "")
    sort_by = request.args.get("orden", "featured")

    filtered = []
    for p in base_products:
        if brand_filter and p.brand != brand_filter:
            continue
        if size_filter and not any(v.size == size_filter and v.stock > 0 for v in p.variants):
            continue
        filtered.append(p)

    if sort_by == "price-asc":
        filtered.sort(key=lambda p: p.price)
    elif sort_by == "price-desc":
        filtered.sort(key=lambda p: p.price, reverse=True)
    else:
        filtered.sort(key=lambda p: (1 if p.is_outlet else 0, 0 if p.is_featured else 1, p.id))

    return render_template(
        "categoria.html",
        slug=slug,
        title=title,
        subtitle=subtitle,
        products=filtered,
        brands=brands,
        sizes=sizes,
        selected_brand=brand_filter,
        selected_size=size_filter,
        sort_by=sort_by,
        is_search=False,
        search_query="",
    )


def _norm_search_text(val):
    raw = str(val or "").strip().lower()
    if not raw:
        return ""
    return "".join(ch for ch in unicodedata.normalize("NFD", raw) if unicodedata.category(ch) != "Mn")


def _product_matches_query(p, q_norm):
    if not q_norm:
        return True
    tokens = [t for t in q_norm.split() if t]
    if not tokens:
        return True
    cat_slug = p.category.slug if p.category else ""
    cat_name = p.category.name if p.category else ""
    var_text = " ".join(f"{v.sku or ''} {v.color or ''} {v.size or ''}" for v in p.variants)
    outlet_kw = "outlet usado usados" if p.is_outlet else ""
    gafas_kw = "gafas gafa antiparras antiparra lentes" if cat_slug == "antiparras" else ""
    casco_kw = "casco cascos helmet" if cat_slug == "cascos" else ""
    indum_kw = "indumentaria ropa remera buzo campera gorra jersey pantalon guantes" if cat_slug == "indumentaria" else ""
    haystack = _norm_search_text(
        f"{p.name} {p.brand} {cat_name} {cat_slug} {p.subcategory or ''} {var_text} {outlet_kw} {gafas_kw} {casco_kw} {indum_kw}"
    )
    return all(tok in haystack for tok in tokens)


@app.route("/buscar")
def buscar():
    q_raw = (request.args.get("q") or "").strip()[:120]
    q_norm = _norm_search_text(q_raw)

    all_active = [p for p in Product.query.filter_by(is_active=True).all() if p.total_stock > 0]
    base_products = [p for p in all_active if _product_matches_query(p, q_norm)] if q_norm else all_active

    brands = sorted(list({p.brand for p in base_products}))
    sizes = sorted(
        list({v.size for p in base_products for v in p.variants if v.stock > 0}),
        key=lambda s: ["XS", "S", "M", "L", "XL", "XXL", "Único"].index(s)
        if s in ["XS", "S", "M", "L", "XL", "XXL", "Único"]
        else 99,
    )

    brand_filter = request.args.get("marca", "")
    size_filter = request.args.get("talle", "")
    sort_by = request.args.get("orden", "featured")

    filtered = []
    for p in base_products:
        if brand_filter and p.brand != brand_filter:
            continue
        if size_filter and not any(v.size == size_filter and v.stock > 0 for v in p.variants):
            continue
        filtered.append(p)

    if sort_by == "price-asc":
        filtered.sort(key=lambda p: p.price)
    elif sort_by == "price-desc":
        filtered.sort(key=lambda p: p.price, reverse=True)
    else:
        filtered.sort(key=lambda p: (1 if p.is_outlet else 0, 0 if p.is_featured else 1, p.id))

    title = f'Resultados para "{q_raw}"' if q_raw else "Todo el catálogo"
    return render_template(
        "categoria.html",
        slug="todos",
        title=title,
        subtitle="",
        products=filtered,
        brands=brands,
        sizes=sizes,
        selected_brand=brand_filter,
        selected_size=size_filter,
        sort_by=sort_by,
        is_search=True,
        search_query=q_raw,
    )


@app.route("/producto/<slug>")
def producto(slug):
    product = Product.query.filter_by(slug=slug).first_or_404()
    related = [
        p
        for p in Product.query.filter(
            Product.is_active.is_(True),
            Product.id != product.id,
            Product.category_id == product.category_id,
        ).all()
        if p.total_stock > 0
    ][:4]
    return render_template(
        "producto.html",
        product=product,
        product_dict=product.to_dict(),
        related_products=related,
    )


@app.route("/checkout")
def checkout():
    now = time.time()
    started_at = session.get("checkout_started_at")
    ref_path = urlparse(request.headers.get("Referer", "")).path
    force_reset = request.args.get("init") == "1" or request.args.get("reset") == "1"

    if (
        not force_reset
        and (not ref_path or ref_path == "/checkout")
        and isinstance(started_at, (int, float))
        and 0 <= (now - float(started_at)) < CHECKOUT_TIMEOUT_SECONDS
    ):
        remaining = max(1, int(round(CHECKOUT_TIMEOUT_SECONDS - (now - float(started_at)))))
    else:
        session["checkout_started_at"] = now
        remaining = CHECKOUT_TIMEOUT_SECONDS

    return render_template(
        "checkout.html",
        checkout_timeout_seconds=CHECKOUT_TIMEOUT_SECONDS,
        checkout_remaining_seconds=remaining,
    )


@app.route("/legales")
def legales():
    return render_template("legales.html")


@app.route("/admin")
def admin_panel():
    return redirect("/pos")


@app.route("/pos")
def pos_panel():
    return render_template("pos.html", is_authed=bool(session.get("admin_authed")))


# ---------------------------------------------------------------------------
# API STOREFRONT (JSON)
# ---------------------------------------------------------------------------


@app.route("/api/search")
def api_search():
    q = _norm_search_text(request.args.get("q") or "")
    if not q:
        return jsonify({"items": [], "total": 0})
    products = [p for p in Product.query.filter_by(is_active=True).all() if p.total_stock > 0]
    matched = [p for p in products if _product_matches_query(p, q)]
    matched.sort(key=lambda p: (1 if p.is_outlet else 0, 0 if p.is_featured else 1, p.id))
    return jsonify({"items": [p.to_dict() for p in matched[:6]], "total": len(matched)})


@app.route("/api/products")
def api_products():
    products = [p for p in Product.query.filter_by(is_active=True).all() if p.total_stock > 0]
    return jsonify([p.to_dict() for p in products])


@app.route("/api/cart/prices")
def api_cart_prices():
    vids_raw = (request.args.get("vids") or "").strip()
    vids = []
    for part in vids_raw.split(",")[:40]:
        part = part.strip()
        if part.isdigit() and int(part) > 0:
            vids.append(int(part))
    if not vids:
        return jsonify({"ok": True, "prices": {}})
    variants = ProductVariant.query.filter(ProductVariant.id.in_(sorted(set(vids)))).all()
    out = {}
    for v in variants:
        if v.product and v.product.is_active:
            out[str(v.id)] = {
                "price": v.product.price,
                "cash_price": v.product.transfer_price,
                "stock": v.stock,
            }
    return jsonify({"ok": True, "prices": out})


@app.route("/api/shipping/quote")
def api_shipping_quote():
    cp = (request.args.get("cp") or "").strip()
    items_raw = (request.args.get("items") or "").strip()
    prod_id_raw = (request.args.get("product_id") or "").strip()
    tier_raw = (request.args.get("tier") or "").strip().lower()

    spec = None
    if items_raw:
        parsed_map = {}
        for chunk in items_raw.split(",")[:30]:
            if ":" in chunk:
                v_s, q_s = chunk.split(":", 1)
                try:
                    vid_i, qty_i = int(v_s), int(q_s)
                    if vid_i > 0 and 0 < qty_i <= 20:
                        parsed_map[vid_i] = parsed_map.get(vid_i, 0) + qty_i
                except ValueError:
                    pass
        if parsed_map:
            spec = _resolve_shipping_spec_from_variants(parsed_map)
    elif prod_id_raw.isdigit():
        prod = db.session.get(Product, int(prod_id_raw))
        spec = _resolve_shipping_spec_for_product(prod)
    elif tier_raw == "small":
        spec = dict(SHIPPING_SPEC_SMALL)

    quote = calculate_andreani_quotes(cp, spec=spec)
    if not quote:
        return jsonify({"ok": False, "error": "Ingresá un código postal válido de 4 dígitos (ej: 6300, 1425, 5000)."}), 400
    return jsonify({"ok": True, **quote})


_CHECKOUT_ATTEMPTS = {}
CHECKOUT_MAX_ATTEMPTS = 8
CHECKOUT_WINDOW_SECONDS = 600  # 10 minutos


def _client_ip():
    return request.remote_addr or "unknown"


def _normalize_cart_items(items_req, max_distinct=30, max_qty_per_variant=20):
    """Consolida ítems por variant_id evitando duplicados, booleanos, negativos o desbordamientos."""
    if not isinstance(items_req, list) or not items_req or len(items_req) > max_distinct:
        return None, "Tu carrito está vacío o supera el máximo de ítems permitidos."
    merged = {}
    for item in items_req:
        if not isinstance(item, dict):
            return None, "Formato de ítem inválido."
        raw_vid = item.get("variant_id")
        raw_qty = item.get("quantity", 1)
        if isinstance(raw_vid, bool) or isinstance(raw_qty, bool):
            return None, "Cantidad o variante inválida."
        if isinstance(raw_qty, float) and not raw_qty.is_integer():
            return None, "La cantidad debe ser un número entero."
        try:
            vid = int(raw_vid)
            qty = int(raw_qty)
        except (TypeError, ValueError):
            return None, "Cantidad o variante inválida."
        if vid <= 0 or qty <= 0 or qty > max_qty_per_variant:
            return None, "Cantidad fuera del rango permitido."
        merged[vid] = merged.get(vid, 0) + qty
        if merged[vid] > max_qty_per_variant:
            return None, f"Máximo {max_qty_per_variant} unidades por talle."
    return merged, None


def expire_stale_unpaid_orders(force=False):
    """Vence automáticamente reservas web por Transferencia impagas pasadas ORDER_RESERVATION_HOURS (24h)."""
    global _LAST_EXPIRY_CHECK_TS
    now_ts = time.time()
    if not force and (now_ts - _LAST_EXPIRY_CHECK_TS) < 60:
        return 0
    _LAST_EXPIRY_CHECK_TS = now_ts
    try:
        cutoff = datetime.utcnow() - timedelta(hours=ORDER_RESERVATION_HOURS)
        stale_orders = (
            Order.query.filter(
                Order.channel == "WEB",
                Order.payment_method == "TRANSFERENCIA",
                Order.payment_status == "PENDING",
                Order.stock_deducted.is_(True),
                Order.created_at < cutoff,
            )
            .with_for_update()
            .all()
        )
        if not stale_orders:
            return 0
        for ord_obj in stale_orders:
            _restore_order_stock_if_needed(
                ord_obj,
                reason_prefix=f"Reserva vencida ({ORDER_RESERVATION_HOURS}h) Pedido",
            )
            ord_obj.payment_status = "CANCELLED"
        db.session.commit()
        return len(stale_orders)
    except Exception as exc:
        db.session.rollback()
        print(f"Error al expirar reservas vencidas: {exc}")
        return 0


@app.before_request
def _auto_expire_reservations_hook():
    if request.path.startswith("/static/") or request.path.startswith("/cdn-img/"):
        return
    expire_stale_unpaid_orders(force=False)


def _mp_rejection_message(status_detail):
    """Traduce códigos de rechazo de Mercado Pago a mensajes claros en español."""
    detail = str(status_detail or "").strip().lower()
    mapping = {
        "cc_rejected_bad_filled_card_number": "Revisá el número de la tarjeta.",
        "cc_rejected_bad_filled_date": "Revisá la fecha de vencimiento de la tarjeta.",
        "cc_rejected_bad_filled_other": "Revisá los datos ingresados de la tarjeta.",
        "cc_rejected_bad_filled_security_code": "Revisá el código de seguridad (CVV) de la tarjeta.",
        "cc_rejected_call_for_authorize": "Debés autorizar este pago ante el banco emisor de tu tarjeta.",
        "cc_rejected_card_disabled": "La tarjeta no está activa. Comunicate con tu banco para habilitarla.",
        "cc_rejected_duplicated_payment": "Ya se procesó un pago idéntico recientemente.",
        "cc_rejected_high_risk": "El pago fue rechazado por prevención de seguridad. Probá con otra tarjeta o medio de pago.",
        "cc_rejected_insufficient_amount": "La tarjeta no tiene saldo o límite suficiente.",
        "cc_rejected_invalid_installments": "La tarjeta no admite esa cantidad de cuotas.",
        "cc_rejected_max_attempts": "Alcanzaste el límite de intentos permitidos con esta tarjeta.",
    }
    return mapping.get(detail, "La tarjeta rechazó el pago. Revisá los datos o probá con otra tarjeta.")


@app.route("/api/checkout", methods=["POST"])
def api_checkout():
    ip = _client_ip()
    now = time.time()
    recent_co = [t for t in _CHECKOUT_ATTEMPTS.get(ip, []) if now - t < CHECKOUT_WINDOW_SECONDS]
    if len(recent_co) >= CHECKOUT_MAX_ATTEMPTS:
        return jsonify({"ok": False, "error": "Demasiados intentos de compra seguidos. Esperá unos minutos."}), 429

    started_at = session.get("checkout_started_at")
    if isinstance(started_at, (int, float)) and (now - float(started_at)) > (CHECKOUT_TIMEOUT_SECONDS + CHECKOUT_GRACE_SECONDS):
        session.pop("checkout_started_at", None)
        return (
            jsonify(
                {
                    "ok": False,
                    "expired": True,
                    "error": "El tiempo límite de 10 minutos para finalizar la compra expiró. Iniciá nuevamente el checkout para verificar disponibilidad.",
                }
            ),
            408,
        )

    expire_stale_unpaid_orders(force=True)

    data = request.get_json(silent=True) or {}
    merged_qty, items_err = _normalize_cart_items(data.get("items"))
    if items_err:
        return jsonify({"ok": False, "error": items_err}), 400

    shipping_option = str(data.get("shipping_option") or "").strip().upper()
    if shipping_option not in (
        "RETIRO_LOCAL",
        "ANDREANI_SUCURSAL",
        "ANDREANI_DOMICILIO",
        "ANDREANI_URGENTE",
    ):
        return jsonify({"ok": False, "error": "Elegí si querés envío por Andreani o retiro en sucursal."}), 400

    is_pickup = shipping_option == "RETIRO_LOCAL"
    required_fields = [
        "customer_name",
        "customer_email",
        "customer_phone",
        "payment_method",
    ]
    if not is_pickup:
        required_fields.extend(["shipping_address", "postal_code", "city", "province"])

    for field in required_fields:
        if not str(data.get(field, "")).strip():
            return jsonify({"ok": False, "error": "Completá todos los campos obligatorios."}), 400

    payment_method = str(data.get("payment_method", "")).strip().upper()
    if payment_method not in ("TRANSFERENCIA", "MERCADOPAGO", "TARJETA"):
        return jsonify({"ok": False, "error": "Seleccioná un medio de pago válido."}), 400

    mp_access_token = os.environ.get("MP_ACCESS_TOKEN", "").strip()
    card_data = data.get("card_data") if isinstance(data.get("card_data"), dict) else {}
    if payment_method == "TARJETA":
        if not mp_access_token:
            return jsonify({"ok": False, "error": "El cobro con tarjeta no está configurado todavía (falta MP_ACCESS_TOKEN)."}), 503
        if not str(card_data.get("token") or "").strip() or not str(card_data.get("payment_method_id") or "").strip():
            return jsonify({"ok": False, "error": "Completá todos los datos de la tarjeta para continuar."}), 400

    if not is_pickup:
        ship_spec = _resolve_shipping_spec_from_variants(merged_qty)
        quote = calculate_andreani_quotes(data.get("postal_code"), spec=ship_spec)
        if not quote:
            return jsonify({"ok": False, "error": "Ingresá un Código Postal válido de 4 dígitos."}), 400

    recent_co.append(now)
    _CHECKOUT_ATTEMPTS[ip] = recent_co

    # Validación y descuento atómico de stock con bloqueo de filas (FOR UPDATE)
    try:
        locked_variants = (
            ProductVariant.query.filter(ProductVariant.id.in_(sorted(merged_qty.keys())))
            .order_by(ProductVariant.id.asc())
            .with_for_update()
            .all()
        )
        variant_map = {v.id: v for v in locked_variants}

        subtotal = 0
        order_items_to_create = []
        use_cash_price = payment_method == "TRANSFERENCIA"

        for variant_id in sorted(merged_qty.keys()):
            qty = merged_qty[variant_id]
            variant = variant_map.get(variant_id)
            if not variant or not variant.product or not variant.product.is_active:
                db.session.rollback()
                return jsonify({"ok": False, "error": "Uno de los productos ya no está disponible."}), 400

            if variant.stock < qty:
                db.session.rollback()
                return (
                    jsonify(
                        {
                            "ok": False,
                            "error": f"Stock insuficiente para {variant.product.name} (Talle {variant.size}). Disponible: {variant.stock}.",
                        }
                    ),
                    409,
                )

            item_unit_price = variant.product.transfer_price if use_cash_price else variant.product.price
            subtotal += item_unit_price * qty
            order_items_to_create.append((variant, qty, item_unit_price))

        discount_amount = 0

        if is_pickup:
            shipping_cost = 0
            ship_addr = "Retiro en sucursal (Santa Rosa, La Pampa)"
            ship_cp = "6300"
            ship_city = "Santa Rosa"
            ship_prov = "La Pampa"
        else:
            opt_match = next((o for o in quote["options"] if o["code"] == shipping_option), None)
            shipping_cost = opt_match["price"] if opt_match else quote["options"][1]["price"]
            ship_addr = data["shipping_address"].strip()[:200]
            ship_cp = data["postal_code"].strip()[:20]
            ship_city = data["city"].strip()[:100]
            ship_prov = data["province"].strip()[:100]
        total = max(0, subtotal - discount_amount + shipping_cost)

        last_order = Order.query.order_by(Order.order_number.desc()).with_for_update().first()
        next_number = (last_order.order_number + 1) if last_order else 1001

        is_mp_deferred = payment_method == "TARJETA" or (payment_method == "MERCADOPAGO" and bool(mp_access_token))

        new_order = Order(
            order_number=next_number,
            customer_name=data["customer_name"].strip()[:120],
            customer_email=data["customer_email"].strip()[:120],
            customer_phone=data["customer_phone"].strip()[:50],
            customer_dni=re.sub(r"\D", "", str(data.get("customer_dni") or ""))[:20],
            shipping_address=ship_addr,
            postal_code=ship_cp,
            city=ship_city,
            province=ship_prov,
            shipping_option=shipping_option,
            payment_method=payment_method,
            payment_status="PENDING",
            shipping_status="UNFULFILLED",
            subtotal=subtotal,
            discount_amount=discount_amount,
            shipping_cost=shipping_cost,
            total=total,
            # Para Tarjeta y Mercado Pago real NO se descuenta stock hasta confirmar aprobación
            stock_deducted=not is_mp_deferred,
        )
        db.session.add(new_order)
        db.session.flush()

        for variant, qty, item_unit_price in order_items_to_create:
            if not is_mp_deferred:
                variant.stock -= qty
            db.session.add(
                OrderItem(
                    order_id=new_order.id,
                    variant_id=variant.id,
                    product_name=variant.product.name,
                    variant_label=f"Talle {variant.size} · {variant.color}",
                    image_url=(variant.product.images_json or ["/static/images/cat-cascos.jpg"])[0],
                    quantity=qty,
                    unit_price=item_unit_price,
                )
            )
            if not is_mp_deferred:
                record_stock_movement(
                    variant,
                    -qty,
                    "VENTA_WEB",
                    reason=f"Pedido Web #{new_order.order_number}",
                    order_id=new_order.id,
                )

        db.session.commit()
        session["last_order_number"] = new_order.order_number

        # Cobro directo con Tarjeta en el sitio (Mercado Pago Checkout API / Card Payment Brick)
        if payment_method == "TARJETA":
            try:
                import mercadopago
                from mercadopago.config import RequestOptions

                sdk = mercadopago.SDK(mp_access_token)
                base_url = (os.environ.get("BASE_URL") or request.host_url).rstrip("/")
                payer_in = card_data.get("payer") if isinstance(card_data.get("payer"), dict) else {}
                ident_in = payer_in.get("identification") if isinstance(payer_in.get("identification"), dict) else {}

                payment_payload = {
                    "transaction_amount": float(total),
                    "token": str(card_data.get("token") or "").strip(),
                    "description": f"Whip Store — Pedido #{new_order.order_number}",
                    "installments": max(1, min(3, int(card_data.get("installments") or 1))),
                    "payment_method_id": str(card_data.get("payment_method_id") or "").strip(),
                    "external_reference": str(new_order.order_number),
                    "statement_descriptor": "WHIP STORE",
                    "payer": {
                        "email": str(payer_in.get("email") or new_order.customer_email).strip(),
                        "identification": {
                            "type": str(ident_in.get("type") or "DNI").strip(),
                            "number": re.sub(r"\D", "", str(ident_in.get("number") or "")),
                        },
                    },
                }
                if card_data.get("issuer_id"):
                    payment_payload["issuer_id"] = str(card_data["issuer_id"]).strip()
                if base_url.startswith("https://") and "localhost" not in base_url and "127.0.0.1" not in base_url:
                    payment_payload["notification_url"] = f"{base_url}/api/webhooks/mercadopago"

                req_opts = RequestOptions(
                    custom_headers={"x-idempotency-key": f"whip-{new_order.order_number}-{uuid.uuid4().hex[:10]}"}
                )
                pay_res = sdk.payment().create(payment_payload, request_options=req_opts)
                pay_body = pay_res.get("response") or {}
                http_status = int(pay_res.get("status") or 500)
                mp_status = str(pay_body.get("status") or "").lower()
                mp_detail = str(pay_body.get("status_detail") or "").lower()
                mp_id = pay_body.get("id")

                if http_status in (200, 201) and mp_status == "approved":
                    new_order.mp_payment_id = str(mp_id or "")[:100]
                    new_order.payment_status = "PAID"
                    new_order.shipping_status = "PREPARING"
                    _deduct_order_stock_if_needed(new_order, "Tarjeta web aprobada Pedido")
                    db.session.commit()
                    session.pop("checkout_started_at", None)
                    return jsonify({"ok": True, "payment_result": "approved", "order": new_order.to_dict()})

                if http_status in (200, 201) and mp_status in ("in_process", "pending"):
                    new_order.mp_payment_id = str(mp_id or "")[:100]
                    db.session.commit()
                    session.pop("checkout_started_at", None)
                    return jsonify({"ok": True, "payment_result": "pending", "order": new_order.to_dict()})

                # Pago rechazado o inválido -> limpiar orden no pagada para que pueda reintentar limpio
                print(f"Pago con tarjeta rechazado Pedido #{new_order.order_number}: status={mp_status} detail={mp_detail} body={pay_body}")
                db.session.delete(new_order)
                db.session.commit()
                return jsonify({"ok": False, "card_rejected": True, "error": _mp_rejection_message(mp_detail)}), 402
            except Exception as card_exc:
                print(f"Error procesando cobro con tarjeta Pedido #{new_order.order_number}: {card_exc}")
                db.session.delete(new_order)
                db.session.commit()
                return jsonify({"ok": False, "error": "No pudimos procesar el pago con tarjeta en este momento. Intentá nuevamente."}), 502

        # Si eligió Mercado Pago (cuenta / redirección Checkout Pro)
        if payment_method == "MERCADOPAGO" and mp_access_token:
            try:
                import mercadopago

                sdk = mercadopago.SDK(mp_access_token)
                base_url = (os.environ.get("BASE_URL") or request.host_url).rstrip("/")
                mp_items = [
                    {
                        "title": f"{variant.product.name} (Talle {variant.size})",
                        "quantity": int(qty),
                        "unit_price": float(variant.product.price),
                        "currency_id": "ARS",
                    }
                    for variant, qty, _ in order_items_to_create
                ]
                if shipping_cost > 0:
                    mp_items.append(
                        {
                            "title": "Envío Andreani",
                            "quantity": 1,
                            "unit_price": float(shipping_cost),
                            "currency_id": "ARS",
                        }
                    )

                pref_data = {
                    "items": mp_items,
                    "payer": {
                        "name": new_order.customer_name,
                        "email": new_order.customer_email,
                    },
                    "external_reference": str(new_order.order_number),
                    "back_urls": {
                        "success": f"{base_url}/pago/exitoso",
                        "pending": f"{base_url}/pago/pendiente",
                        "failure": f"{base_url}/pago/fallido",
                    },
                    "notification_url": f"{base_url}/api/webhooks/mercadopago",
                }
                if base_url.startswith("https://"):
                    pref_data["auto_return"] = "approved"

                pref_res = sdk.preference().create(pref_data)
                pref = pref_res.get("response") or {}
                init_point = pref.get("init_point") or pref.get("sandbox_init_point")
                if init_point:
                    session.pop("checkout_started_at", None)
                    return jsonify({"ok": True, "order": new_order.to_dict(), "init_point": init_point})
                print(f"Mercado Pago no devolvió link de pago para Pedido #{new_order.order_number}: {pref}")
                return jsonify({"ok": False, "error": "No pudimos generar el link de Mercado Pago. Intentá nuevamente o elegí Transferencia."}), 502
            except Exception as mp_exc:
                print(f"Error al conectar con Mercado Pago para Pedido #{new_order.order_number}: {mp_exc}")
                return jsonify({"ok": False, "error": "Error al conectar con Mercado Pago. Intentá nuevamente en unos instantes."}), 502

        session.pop("checkout_started_at", None)
        return jsonify({"ok": True, "order": new_order.to_dict()})
    except Exception as exc:
        db.session.rollback()
        print(f"Error al procesar pedido en /api/checkout: {exc}")
        return jsonify({"ok": False, "error": "No pudimos procesar tu pedido. Intentá nuevamente."}), 500


def _deduct_order_stock_if_needed(order, reason_prefix="Pago MP aprobado Pedido"):
    """Descuenta el stock de un pedido una única vez cuando se confirma el pago."""
    if not order or order.stock_deducted:
        return
    for item in order.items:
        if item.variant_id:
            variant = ProductVariant.query.filter_by(id=item.variant_id).with_for_update().first()
            if variant:
                if variant.stock < item.quantity:
                    shortage = item.quantity - variant.stock
                    alert = f"[ALERTA STOCK: faltan {shortage} u. de {variant.sku}]"
                    order.notes = f"{order.notes or ''} {alert}".strip()[:255]
                deducted = min(variant.stock, item.quantity)
                variant.stock = max(0, variant.stock - item.quantity)
                if deducted > 0:
                    record_stock_movement(
                        variant,
                        -deducted,
                        "VENTA_WEB",
                        reason=f"{reason_prefix} #{order.order_number}",
                        order_id=order.id,
                    )
    order.stock_deducted = True
    order.stock_restored = False


def _restore_order_stock_if_needed(order, reason_prefix="Pago cancelado/rechazado"):
    """Devuelve el stock solo si previamente llegó a descontarse."""
    if not order or not order.stock_deducted:
        return
    for item in order.items:
        if item.variant_id:
            variant = ProductVariant.query.filter_by(id=item.variant_id).with_for_update().first()
            if variant:
                variant.stock += item.quantity
                record_stock_movement(
                    variant,
                    item.quantity,
                    "DEVOLUCION",
                    reason=f"{reason_prefix} #{order.order_number}",
                    order_id=order.id,
                )
    order.stock_restored = True
    order.stock_deducted = False


def _verify_mp_webhook_signature(payment_id):
    """Verifica la firma HMAC-SHA256 oficial de Mercado Pago (x-signature) si MP_WEBHOOK_SECRET está configurada."""
    secret = os.environ.get("MP_WEBHOOK_SECRET", "").strip()
    if not secret:
        return True
    sig_header = request.headers.get("x-signature", "").strip()
    req_id = request.headers.get("x-request-id", "").strip()
    if not sig_header:
        return False
    parts = {}
    for kv in sig_header.split(","):
        if "=" in kv:
            k, v = kv.split("=", 1)
            parts[k.strip()] = v.strip()
    ts = parts.get("ts", "")
    v1 = parts.get("v1", "")
    if not ts or not v1:
        return False
    manifest = f"id:{payment_id};request-id:{req_id};ts:{ts};"
    expected = hmac.new(secret.encode("utf-8"), manifest.encode("utf-8"), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, v1.lower())


def _verify_and_apply_mp_payment(payment_id, expected_order_number=None, source_label="MP"):
    """Consulta la API oficial de Mercado Pago para verificar estado, moneda, unicidad y monto real del pago."""
    mp_access_token = os.environ.get("MP_ACCESS_TOKEN", "").strip()
    if not mp_access_token or not payment_id:
        return None
    try:
        import mercadopago

        sdk = mercadopago.SDK(mp_access_token)
        pay_res = sdk.payment().get(payment_id)
        payment = pay_res.get("response") or {}
        mp_status = str(payment.get("status") or "").lower()
        currency = str(payment.get("currency_id") or "").upper()
        ext_ref = str(payment.get("external_reference") or "").strip()
        paid_amount = float(payment.get("transaction_amount") or 0)

        if currency != "ARS" or not ext_ref.isdigit():
            return None
        order_num = int(ext_ref)
        if expected_order_number is not None and order_num != int(expected_order_number):
            return None

        order = Order.query.filter_by(order_number=order_num).with_for_update().first()
        if not order:
            return None

        # Evitar reutilización de un mismo payment_id en otra orden distinta
        dup_order = Order.query.filter(
            Order.mp_payment_id == str(payment_id),
            Order.id != order.id,
        ).first()
        if dup_order:
            return None

        order.mp_payment_id = str(payment_id)[:100]
        if mp_status == "approved" and paid_amount >= (float(order.total) - 1.0):
            order.payment_status = "PAID"
            if order.shipping_status == "UNFULFILLED":
                order.shipping_status = "PREPARING"
            _deduct_order_stock_if_needed(order, f"{source_label} aprobado Pedido")
        elif mp_status in ("rejected", "cancelled", "refunded", "charged_back"):
            if order.payment_status != "PAID" or mp_status in ("refunded", "charged_back"):
                order.payment_status = "CANCELLED"
                _restore_order_stock_if_needed(order, f"{source_label} ({mp_status}) Pedido")
        db.session.commit()
        return order
    except Exception as exc:
        db.session.rollback()
        print(f"Error verificando pago MP #{payment_id}: {exc}")
        return None


@app.route("/pago/<status>")
def pago_resultado(status):
    if status not in ("exitoso", "pendiente", "fallido"):
        status = "pendiente"
    payment_id = (request.args.get("payment_id") or request.args.get("collection_id") or "").strip()
    ext_ref = (request.args.get("external_reference") or "").strip()
    order = None
    mp_configured = bool(os.environ.get("MP_ACCESS_TOKEN", "").strip())

    if ext_ref.isdigit():
        expected_num = int(ext_ref)
        if mp_configured and payment_id:
            # Solo actualiza el pedido verificando contra la API real de Mercado Pago
            order = _verify_and_apply_mp_payment(payment_id, expected_order_number=expected_num, source_label="Retorno MP")
        if not order and (session.get("last_order_number") == expected_num or session.get("admin_authed")):
            order = Order.query.filter_by(order_number=expected_num, channel="WEB").first()

    return render_template("pago_resultado.html", status=status, order=order, payment_id=payment_id)


@app.route("/api/webhooks/mercadopago", methods=["POST", "GET"])
def api_webhook_mercadopago():
    """Webhook oficial de Mercado Pago: verifica firma (si existe) y consulta API oficial de MP."""
    mp_access_token = os.environ.get("MP_ACCESS_TOKEN", "").strip()
    if not mp_access_token:
        return jsonify({"ok": True, "ignored": True}), 200

    data = request.get_json(silent=True) or {}
    payment_id = (
        request.args.get("data.id")
        or request.args.get("id")
        or (data.get("data") or {}).get("id")
        or data.get("id")
    )
    topic = request.args.get("type") or request.args.get("topic") or data.get("type") or data.get("topic") or ""

    if not payment_id or (topic and "payment" not in str(topic)):
        return jsonify({"ok": True}), 200

    if not _verify_mp_webhook_signature(payment_id):
        return jsonify({"ok": False, "error": "Firma de webhook inválida"}), 401

    _verify_and_apply_mp_payment(payment_id, source_label="Webhook MP")
    return jsonify({"ok": True}), 200


# ---------------------------------------------------------------------------
# API ADMIN (/api/admin/*)
# ---------------------------------------------------------------------------


def _check_same_origin():
    """Protección anti-CSRF para peticiones que mutan estado (POST / PATCH / DELETE)."""
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return None
    if request.headers.get("Sec-Fetch-Site", "").lower() == "cross-site":
        return jsonify({"ok": False, "error": "Solicitud cross-site bloqueada (CSRF)."}), 403
    req_host = (request.host or "").lower()
    origin = request.headers.get("Origin", "").strip()
    if origin:
        if (urlparse(origin).netloc or "").lower() != req_host:
            return jsonify({"ok": False, "error": "Origen no autorizado (CSRF)."}), 403
        return None
    referer = request.headers.get("Referer", "").strip()
    if referer and (urlparse(referer).netloc or "").lower() != req_host:
        return jsonify({"ok": False, "error": "Referer no autorizado (CSRF)."}), 403
    return None


def require_admin():
    if not session.get("admin_authed"):
        return jsonify({"ok": False, "error": "No autorizado"}), 401
    csrf_err = _check_same_origin()
    if csrf_err:
        return csrf_err
    return None


_LOGIN_ATTEMPTS = {}
LOGIN_MAX_ATTEMPTS = 5
LOGIN_WINDOW_SECONDS = 600  # 10 minutos


@app.route("/api/admin/login", methods=["POST"])
def api_admin_login():
    ip = _client_ip()
    now = time.time()
    recent = [t for t in _LOGIN_ATTEMPTS.get(ip, []) if now - t < LOGIN_WINDOW_SECONDS]
    if len(recent) >= LOGIN_MAX_ATTEMPTS:
        wait_min = max(1, int((LOGIN_WINDOW_SECONDS - (now - recent[0])) // 60) + 1)
        return jsonify({"ok": False, "error": f"Demasiados intentos fallidos. Esperá {wait_min} min."}), 429

    if os.environ.get("RAILWAY_ENVIRONMENT") and not os.environ.get("ADMIN_PASSWORD", "").strip():
        return jsonify({"ok": False, "error": "Configurá ADMIN_PASSWORD en las variables de Railway."}), 503

    data = request.get_json(silent=True) or {}
    user_in = (data.get("email") or data.get("username") or "").strip().lower()
    password = (data.get("password") or "").strip()

    expected_user = (
        os.environ.get("ADMIN_USERNAME")
        or os.environ.get("ADMIN_EMAIL")
        or "admin@whip-helmets.com.ar"
    ).strip().lower()
    expected_password = os.environ.get("ADMIN_PASSWORD", "whip2026").strip()

    if hmac.compare_digest(user_in, expected_user) and hmac.compare_digest(password, expected_password):
        _LOGIN_ATTEMPTS.pop(ip, None)
        session.permanent = True
        session["admin_authed"] = True
        return jsonify({"ok": True})

    recent.append(now)
    _LOGIN_ATTEMPTS[ip] = recent
    return jsonify({"ok": False, "error": "Credenciales incorrectas."}), 401


@app.route("/api/admin/logout", methods=["POST"])
def api_admin_logout():
    csrf_err = _check_same_origin()
    if csrf_err:
        return csrf_err
    session.pop("admin_authed", None)
    return jsonify({"ok": True})


@app.route("/api/admin/state")
def api_admin_state():
    unauth = require_admin()
    if unauth:
        return unauth

    products = Product.query.order_by(Product.id.desc()).all()
    orders = Order.query.order_by(Order.id.desc()).all()

    low_stock = []
    for p in products:
        for v in p.variants:
            if v.stock <= 2:
                low_stock.append(
                    {
                        "product_id": p.id,
                        "product_name": p.name,
                        "variant_id": v.id,
                        "size": v.size,
                        "sku": v.sku,
                        "stock": v.stock,
                    }
                )
    low_stock.sort(key=lambda x: x["stock"])

    return jsonify(
        {
            "ok": True,
            "products": [p.to_dict() for p in products],
            "orders": [o.to_dict() for o in orders],
            "low_stock": low_stock,
        }
    )


@app.route("/api/admin/variant/<int:variant_id>", methods=["PATCH"])
def api_admin_update_variant(variant_id):
    unauth = require_admin()
    if unauth:
        return unauth
    variant = db.session.get(ProductVariant, variant_id)
    if not variant:
        return jsonify({"ok": False, "error": "Variante no encontrada"}), 404
    data = request.get_json(silent=True) or {}
    old_stock = variant.stock
    new_stock = max(0, int(data.get("stock", variant.stock)))
    variant.stock = new_stock
    delta = new_stock - old_stock
    if delta != 0:
        record_stock_movement(
            variant,
            delta,
            "INGRESO" if delta > 0 else "AJUSTE",
            reason="Ajuste manual desde /admin",
        )
    db.session.commit()
    return jsonify({"ok": True, "variant": variant.to_dict()})


@app.route("/api/pos/web-orders-ping", methods=["GET"])
def api_pos_web_orders_ping():
    unauth = require_admin()
    if unauth:
        return unauth
    after_raw = request.args.get("after_id", "").strip()
    base_q = Order.query.filter(Order.channel == "WEB", Order.payment_status != "CANCELLED")
    latest = base_q.order_by(Order.id.desc()).first()
    latest_id = latest.id if latest else 0

    if not after_raw:
        return jsonify({"ok": True, "latest_id": latest_id, "new_orders": []})

    try:
        after_id = int(after_raw)
    except ValueError:
        return jsonify({"ok": True, "latest_id": latest_id, "new_orders": []})

    new_orders = base_q.filter(Order.id > after_id).order_by(Order.id.asc()).all()
    payload = []
    for o in new_orders:
        payload.append(
            {
                "id": o.id,
                "order_number": o.order_number,
                "customer_name": o.customer_name,
                "total": o.total,
                "payment_method": o.payment_method,
                "payment_status": o.payment_status,
                "items": [
                    {
                        "product_name": it.product_name,
                        "variant_label": it.variant_label,
                        "quantity": it.quantity,
                    }
                    for it in o.items
                ],
            }
        )
    return jsonify({"ok": True, "latest_id": latest_id, "new_orders": payload})


def _restore_canonical_cloudinary_url(u):
    m = re.match(
        r"^(?:https?://[^/]+)?/cdn-img/\d+/([a-z0-9_-]{2,40})/(.+?)\.(?:webp|jpg)$",
        str(u or "").strip(),
        re.IGNORECASE,
    )
    if m:
        return f"https://res.cloudinary.com/{m.group(1).lower()}/image/upload/{m.group(2)}"
    return str(u or "").strip()


def _sanitize_image_urls(raw_list):
    """Permite únicamente rutas locales (/static/...) o URLs http(s) válidas, restaurando URLs /cdn-img/ a su origen."""
    if not isinstance(raw_list, list):
        return []
    cleaned = []
    for item in raw_list:
        u = _restore_canonical_cloudinary_url(item)
        if u.startswith("/static/") or u.startswith("https://") or u.startswith("http://"):
            cleaned.append(u[:500])
    return cleaned


def _sanitize_color_images(raw_map):
    """Mapea nombre de color -> URL de foto válida."""
    if not isinstance(raw_map, dict):
        return {}
    out = {}
    for k, val in raw_map.items():
        c_name = str(k or "").strip()[:60]
        if not c_name:
            continue
        valid = _sanitize_image_urls([val])
        if valid:
            out[c_name] = valid[0]
    return out


def _ensure_unique_variant_sku(candidate, used_set, exclude_variant_id=None):
    base = re.sub(r"[^A-Za-z0-9._/-]+", "-", str(candidate or "").strip().upper()).strip("-")[:70] or "SKU"
    sku = base
    n = 2
    while True:
        if sku not in used_set:
            q = ProductVariant.query.filter_by(sku=sku)
            if exclude_variant_id:
                q = q.filter(ProductVariant.id != exclude_variant_id)
            if not q.first():
                used_set.add(sku)
                return sku
        sku = f"{base[:64]}-{n}"
        n += 1


@app.route("/api/admin/upload-image", methods=["POST"])
def api_admin_upload_image():
    unauth = require_admin()
    if unauth:
        return unauth

    file = request.files.get("file")
    if not file or not file.filename:
        return jsonify({"ok": False, "error": "No se seleccionó ningún archivo."}), 400

    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
        return jsonify({"ok": False, "error": "Formato no permitido. Usá PNG, JPG o WEBP."}), 400

    # Verificación binaria real con Pillow para impedir subida de archivos no-imagen disfrazados
    try:
        from PIL import Image

        img_check = Image.open(file.stream)
        img_fmt = (img_check.format or "").upper()
        img_check.verify()
        file.stream.seek(0)
        if img_fmt not in ("PNG", "JPEG", "WEBP", "GIF"):
            return jsonify({"ok": False, "error": "El archivo no es una imagen válida."}), 400
    except Exception:
        return jsonify({"ok": False, "error": "El archivo subido está dañado o no es una imagen válida."}), 400

    # Si Cloudinary está configurado en variables de entorno, subir allí (persistente en Railway)
    cld_name = os.environ.get("CLOUDINARY_CLOUD_NAME", "").strip()
    cld_key = os.environ.get("CLOUDINARY_API_KEY", "").strip()
    cld_secret = os.environ.get("CLOUDINARY_API_SECRET", "").strip()
    if cld_name and cld_key and cld_secret:
        try:
            import cloudinary
            import cloudinary.uploader

            cloudinary.config(cloud_name=cld_name, api_key=cld_key, api_secret=cld_secret, secure=True)
            res = cloudinary.uploader.upload(file, folder="whip-store")
            return jsonify({"ok": True, "url": res["secure_url"]})
        except Exception as exc:
            return jsonify({"ok": False, "error": f"Error subiendo a Cloudinary: {exc}"}), 502

    upload_dir = os.path.join(app.static_folder, "images", "uploads")
    os.makedirs(upload_dir, exist_ok=True)

    safe_base = secure_filename(os.path.splitext(file.filename)[0]) or "producto"
    filename = f"{safe_base}-{int(time.time())}{ext}"
    filepath = os.path.join(upload_dir, filename)
    file.save(filepath)

    return jsonify({"ok": True, "url": f"/static/images/uploads/{filename}"})


@app.route("/api/admin/product/<int:product_id>", methods=["PATCH", "DELETE"])
def api_admin_product(product_id):
    unauth = require_admin()
    if unauth:
        return unauth
    product = db.session.get(Product, product_id)
    if not product:
        return jsonify({"ok": False, "error": "Producto no encontrado"}), 404

    if request.method == "DELETE":
        db.session.delete(product)
        db.session.commit()
        return jsonify({"ok": True})

    data = request.get_json(silent=True) or {}
    try:
        if "name" in data and str(data["name"]).strip():
            product.name = str(data["name"]).strip()
        if "brand" in data and str(data["brand"]).strip():
            product.brand = str(data["brand"]).strip()
        if "category_slug" in data:
            cat = Category.query.filter_by(slug=str(data["category_slug"]).strip()).first()
            if cat:
                product.category = cat
        if "description" in data:
            product.description = str(data["description"] or "").strip()
        if "price" in data:
            product.price = max(0, int(data["price"]))
        if "local_list_price" in data:
            llp = data["local_list_price"]
            product.local_list_price = int(llp) if llp and int(llp) > 0 else None
        if "cash_price" in data:
            cp = data["cash_price"]
            product.cash_price = int(cp) if cp and int(cp) > 0 else None
        if "compare_at_price" in data:
            cap = data["compare_at_price"]
            product.compare_at_price = int(cap) if cap and int(cap) > 0 else None
        if "transfer_discount" in data:
            product.transfer_discount = max(0, min(90, int(data["transfer_discount"] or 0)))
        if "is_active" in data:
            product.is_active = bool(data["is_active"])
        if "is_featured" in data:
            product.is_featured = bool(data["is_featured"])
        if "is_outlet" in data:
            product.is_outlet = bool(data["is_outlet"])
        if "subcategory" in data:
            product.subcategory = str(data["subcategory"] or "").strip().lower()
        if "images" in data and isinstance(data["images"], list):
            product.images_json = _sanitize_image_urls(data["images"])
        if "color_images" in data and isinstance(data["color_images"], dict):
            product.color_images_json = _sanitize_color_images(data["color_images"])

        if "variants" in data and isinstance(data["variants"], list):
            existing_map = {v.id: v for v in product.variants}
            kept_ids = set()
            used_skus = set()

            for idx, vdata in enumerate(data["variants"]):
                size = str(vdata.get("size") or "").strip()
                if not size:
                    continue
                color = str(vdata.get("color") or "Único").strip() or "Único"
                raw_sku = str(vdata.get("sku") or "").strip()
                col_tag = re.sub(r"[^A-Za-z0-9]+", "", color[:3].upper()) or "COL"
                if not raw_sku:
                    raw_sku = f"{product.brand[:3].upper()}-{product.id}-{col_tag}-{size}"
                vid = vdata.get("id")
                vid_int = int(vid) if (vid and str(vid).isdigit() and int(vid) in existing_map) else None
                sku = _ensure_unique_variant_sku(raw_sku, used_skus, exclude_variant_id=vid_int)
                new_stock = max(0, int(vdata.get("stock") or 0))

                if vid_int:
                    v = existing_map[vid_int]
                    kept_ids.add(v.id)
                    old_stock = v.stock
                    v.size = size
                    v.color = color
                    v.sku = sku
                    v.stock = new_stock
                    delta = new_stock - old_stock
                    if delta != 0:
                        record_stock_movement(
                            v,
                            delta,
                            "INGRESO" if delta > 0 else "AJUSTE",
                            reason="Edición de producto desde POS",
                        )
                else:
                    v = ProductVariant(
                        product_id=product.id,
                        size=size,
                        color=color,
                        sku=sku,
                        stock=new_stock,
                    )
                    db.session.add(v)
                    db.session.flush()
                    kept_ids.add(v.id)
                    if new_stock > 0:
                        record_stock_movement(v, new_stock, "INGRESO", reason="Nueva variante desde POS")

            for old_id, old_v in existing_map.items():
                if old_id not in kept_ids:
                    OrderItem.query.filter_by(variant_id=old_id).update({"variant_id": None})
                    StockMovement.query.filter_by(variant_id=old_id).update({"variant_id": None})
                    db.session.delete(old_v)

        db.session.commit()
        return jsonify({"ok": True, "product": product.to_dict()})
    except Exception as exc:
        db.session.rollback()
        return jsonify({"ok": False, "error": f"Error al guardar cambios: {exc}"}), 400


@app.route("/api/admin/products/bulk-price", methods=["POST"])
def api_admin_bulk_price_adjust():
    unauth = require_admin()
    if unauth:
        return unauth

    data = request.get_json(silent=True) or {}
    cat_key = str(data.get("category") or "").strip().lower()
    brand_filter = str(data.get("brand") or "").strip()
    direction = str(data.get("direction") or "increase").strip().lower()
    pct = abs(_clean_float(data.get("percent"), 0.0))
    raw_targets = data.get("targets") if isinstance(data.get("targets"), list) else []
    valid_targets = {"price", "local_list_price", "cash_price"}
    targets = [t for t in raw_targets if t in valid_targets]
    round_to = _clean_int(data.get("round_to"), 1)
    if round_to not in (1, 10, 100, 500, 1000):
        round_to = 1

    valid_cats = {
        "cascos",
        "indumentaria",
        "indumentaria:competicion",
        "indumentaria:casual",
        "antiparras",
        "outlet",
        "todas",
    }
    if cat_key not in valid_cats:
        return jsonify({"ok": False, "error": "Seleccioná una categoría válida."}), 400
    if not targets:
        return jsonify({"ok": False, "error": "Elegí al menos un tipo de precio a modificar (3 s/interés, Lista o Efectivo)."}), 400
    if direction not in ("increase", "decrease"):
        return jsonify({"ok": False, "error": "Dirección de ajuste inválida."}), 400
    if pct <= 0:
        return jsonify({"ok": False, "error": "Ingresá un porcentaje mayor a 0 (ej: 5 o 7.5)."}), 400
    if direction == "decrease" and pct >= 100:
        return jsonify({"ok": False, "error": "La disminución porcentual debe ser menor al 100%."}), 400
    if direction == "increase" and pct > 500:
        return jsonify({"ok": False, "error": "El aumento porcentual máximo por operación es 500%."}), 400

    mult = (1.0 + pct / 100.0) if direction == "increase" else (1.0 - pct / 100.0)

    def _apply_pct(val):
        raw_val = float(val) * mult
        if round_to > 1:
            res = int(raw_val / round_to + 0.5) * round_to
        else:
            res = int(raw_val + 0.5)
        return max(1, res)

    all_products = Product.query.all()
    matched = []
    for p in all_products:
        p_cat = p.category.slug if p.category else "cascos"
        p_sub = (p.subcategory or "").strip().lower()
        if cat_key == "todas":
            pass
        elif cat_key == "outlet":
            if not p.is_outlet:
                continue
        elif ":" in cat_key:
            base_c, sub_c = cat_key.split(":", 1)
            if p_cat != base_c or p_sub != sub_c:
                continue
        else:
            if p_cat != cat_key:
                continue

        if brand_filter and brand_filter.upper() != "TODAS":
            if (p.brand or "").strip().lower() != brand_filter.lower():
                continue

        matched.append(p)

    if not matched:
        return jsonify({"ok": False, "error": "No hay productos que coincidan con la categoría/marca elegida."}), 400

    updated_count = 0
    counts_by_target = {"price": 0, "local_list_price": 0, "cash_price": 0}

    try:
        for p in matched:
            old_price = int(p.price or 0)
            old_local = int(p.local_list_price) if (p.local_list_price and p.local_list_price > 0) else None
            old_cash = int(p.cash_price) if (p.cash_price and p.cash_price > 0) else None
            changed = False

            # Si solo cambia 3 s/interés y el producto no tenía cash_price explícito,
            # fijamos el efectivo anterior para no arrastrarlo sin querer.
            if "price" in targets and "cash_price" not in targets and old_cash is None and old_price > 0:
                p.cash_price = old_price

            if "price" in targets and old_price > 0:
                p.price = _apply_pct(old_price)
                counts_by_target["price"] += 1
                changed = True

            if "local_list_price" in targets and old_local is not None:
                p.local_list_price = _apply_pct(old_local)
                counts_by_target["local_list_price"] += 1
                changed = True

            if "cash_price" in targets:
                base_cash = old_cash if old_cash is not None else old_price
                if base_cash > 0:
                    p.cash_price = _apply_pct(base_cash)
                    counts_by_target["cash_price"] += 1
                    changed = True

            if changed:
                updated_count += 1

        db.session.commit()
        return jsonify(
            {
                "ok": True,
                "matched_count": len(matched),
                "updated_count": updated_count,
                "counts_by_target": counts_by_target,
            }
        )
    except Exception as exc:
        db.session.rollback()
        return jsonify({"ok": False, "error": f"Error al actualizar precios: {exc}"}), 500


@app.route("/api/admin/products", methods=["POST"])
def api_admin_create_product():
    unauth = require_admin()
    if unauth:
        return unauth
    data = request.get_json(silent=True) or {}
    name = (data.get("name") or "").strip()
    if not name:
        return jsonify({"ok": False, "error": "El nombre es obligatorio."}), 400

    brand = (data.get("brand") or "Whip").strip()
    cat_slug = (data.get("category_slug") or "cascos").strip()
    cat = Category.query.filter_by(slug=cat_slug).first() or Category.query.first()
    price = max(1000, int(data.get("price") or 350000))
    llp_raw = data.get("local_list_price")
    local_list_price = int(llp_raw) if llp_raw and int(llp_raw) > 0 else None
    cp_raw = data.get("cash_price")
    cash_price = int(cp_raw) if cp_raw and int(cp_raw) > 0 else None
    cap_raw = data.get("compare_at_price")
    compare_at_price = int(cap_raw) if cap_raw and int(cap_raw) > 0 else None
    color = (data.get("color") or "Negro Mate").strip()
    description = (data.get("description") or "").strip() or "Producto cargado desde el gestor Whip POS."
    raw_imgs = data.get("images") if isinstance(data.get("images"), list) else []
    cleaned_imgs = _sanitize_image_urls(raw_imgs)
    if not cleaned_imgs:
        cleaned_imgs = ["/static/images/cat-cascos.jpg"]
    cleaned_color_imgs = _sanitize_color_images(data.get("color_images"))
    stock_s = max(0, int(data.get("stock_s") or 0))
    stock_m = max(0, int(data.get("stock_m") or 0))
    stock_l = max(0, int(data.get("stock_l") or 0))
    stock_xl = max(0, int(data.get("stock_xl") or 0))

    slug_base = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    slug = f"{slug_base}-{str(int(time.time()))[-4:]}"
    sku_prefix = f"{brand[:3].upper()}-{str(int(time.time()))[-4:]}"

    prod = Product(
        name=name,
        slug=slug,
        brand=brand,
        category=cat,
        price=price,
        local_list_price=local_list_price,
        cash_price=cash_price,
        compare_at_price=compare_at_price,
        transfer_discount=15,
        is_active=True,
        is_featured=True,
        is_outlet=bool(data.get("is_outlet", False)),
        subcategory=str(data.get("subcategory") or "").strip().lower(),
        description=description,
        images_json=cleaned_imgs,
        color_images_json=cleaned_color_imgs,
        specs_json={
            "Homologación": "ECE 22.06 / DOT",
            "Peso aproximado": "1.350 g",
            "Material": "Compuesto de alta resistencia",
            "Interior": "Desmontable y lavable",
            "Condición": "Nuevo",
        },
    )
    db.session.add(prod)
    db.session.flush()

    used_skus = set()
    raw_variants = data.get("variants") if isinstance(data.get("variants"), list) else []
    valid_in_variants = [v for v in raw_variants if isinstance(v, dict) and str(v.get("size") or "").strip()]

    if valid_in_variants:
        for vdata in valid_in_variants:
            v_size = str(vdata.get("size") or "").strip()[:20]
            v_color = str(vdata.get("color") or color or "Único").strip()[:60] or "Único"
            v_stock = max(0, int(vdata.get("stock") or 0))
            col_tag = re.sub(r"[^A-Za-z0-9]+", "", v_color[:3].upper()) or "COL"
            raw_sku = str(vdata.get("sku") or "").strip() or f"{sku_prefix}-{col_tag}-{v_size}"
            final_sku = _ensure_unique_variant_sku(raw_sku, used_skus)
            v = ProductVariant(
                product_id=prod.id,
                size=v_size,
                color=v_color,
                sku=final_sku,
                stock=v_stock,
            )
            db.session.add(v)
            db.session.flush()
            if v_stock > 0:
                record_stock_movement(v, v_stock, "INGRESO", reason="Stock inicial al crear producto")
    else:
        for size, st in [("S", stock_s), ("M", stock_m), ("L", stock_l), ("XL", stock_xl)]:
            final_sku = _ensure_unique_variant_sku(f"{sku_prefix}-{size}", used_skus)
            v = ProductVariant(
                product_id=prod.id,
                size=size,
                color=color,
                sku=final_sku,
                stock=st,
            )
            db.session.add(v)
            db.session.flush()
            if st > 0:
                record_stock_movement(v, st, "INGRESO", reason="Stock inicial al crear producto")
    db.session.commit()
    return jsonify({"ok": True, "product": prod.to_dict()})


IMPORT_COLUMNS = [
    "proveedor",
    "codigo_base",
    "nombre",
    "marca",
    "categoria",
    "subcategoria",
    "outlet",
    "color",
    "costo_neto",
    "iva_pct",
    "costo_compra",
    "margen_pct",
    "precio_lista",
    "dto_efectivo_pct",
    "precio_efectivo",
    "precio_tachado",
    "stock_s",
    "stock_m",
    "stock_l",
    "stock_xl",
    "stock_xxl",
    "stock_unico",
    "otros_talles",
    "publicar",
]


def _build_import_template_bytes():
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Productos"

    ws.append(IMPORT_COLUMNS)
    header_fill = PatternFill(start_color="111111", end_color="111111", fill_type="solid")
    edit_fill = PatternFill(start_color="ECFDF5", end_color="ECFDF5", fill_type="solid")
    header_font = Font(color="FFFFFF", bold=True, size=10)
    for col_idx in range(1, len(IMPORT_COLUMNS) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")

    sample_rows = [
        [
            "Global Branding", "31369-255", "Casco V1 Solid", "Fox", "cascos", "", "no", "Negro Mate",
            284900, 21, "=ROUND(I2*(1+J2/100),0)", 80, "=ROUND(K2*(1+L2/100),0)", 15, "=ROUND(M2*(1-N2/100),0)", "",
            0, 1, 1, 0, 0, 0, "", "no",
        ],
        [
            "Radikal Racing", "1052", "Conjunto Solid Grey Mx", "Radikal", "indumentaria", "competicion", "no", "Gris",
            94000.5, 0, "=ROUND(I3*(1+J3/100),0)", 122.22, "=ROUND(K3*(1+L3/100),0)", 15, "=ROUND(M3*(1-N3/100),0)", "",
            0, 0, 0, 0, 0, 0, "32/34:1", "no",
        ],
        [
            "Race In", "5103225-7266", "Gafas Vision 3 Wordmark", "Alpinestars", "antiparras", "", "no", "Blanco Gold Mirror",
            41651.24, 21, "=ROUND(I4*(1+J4/100),0)", 100, "=ROUND(K4*(1+L4/100),0)", 15, "=ROUND(M4*(1-N4/100),0)", "",
            0, 0, 0, 0, 0, 1, "", "no",
        ],
    ]
    for r_idx, row in enumerate(sample_rows, start=2):
        ws.append(row)
        for col_idx in (9, 10, 12, 14):
            ws.cell(row=r_idx, column=col_idx).fill = edit_fill
        for col_idx in (9, 11, 13, 15, 16):
            ws.cell(row=r_idx, column=col_idx).number_format = "#,##0"

    widths = [18, 15, 32, 14, 14, 14, 8, 18, 13, 9, 14, 12, 14, 15, 15, 14, 8, 8, 8, 8, 9, 11, 16, 9]
    for idx, w in enumerate(widths, start=1):
        col_letter = openpyxl.utils.get_column_letter(idx)
        ws.column_dimensions[col_letter].width = w
    ws.freeze_panes = "D2"

    ws2 = wb.create_sheet("Instrucciones")
    ws2.append(["Columna", "Valores permitidos / Explicación"])
    ws2["A1"].font = Font(bold=True)
    ws2["B1"].font = Font(bold=True)
    guide = [
        ("proveedor / codigo_base", "Opcional. Nombre del proveedor y código base del artículo para armar el SKU."),
        ("nombre", "Obligatorio. Nombre del modelo (ej: Casco Fox V1 Solid)."),
        ("marca", "Obligatorio. Marca (ej: Alpinestars, Fox, Radikal)."),
        ("categoria", "Obligatorio. Escribir: cascos, indumentaria o antiparras."),
        ("subcategoria", "Solo para indumentaria: competicion o casual."),
        ("outlet", "Opcional. 'si' si es usado/outlet, o 'no' (por defecto 'no')."),
        ("color", "Color principal del artículo (ej: Negro, Blanco, Azul Marino)."),
        ("costo_neto / iva_pct", "Costo unitario de factura y % de IVA (21 si es Factura A/+imp, 0 si ya es costo final)."),
        ("costo_compra", "Calculado automático: Costo Neto + IVA."),
        ("margen_pct", "MODIFICABLE (celda verde): % de ganancia a sumar sobre costo_compra (ej: 100 duplica el costo)."),
        ("precio_lista", "Calculado automático (o podés escribir un número fijo encima): Precio Lista / 3 cuotas."),
        ("dto_efectivo_pct", "MODIFICABLE (celda verde): % de descuento para Efectivo / Transferencia (por defecto 15)."),
        ("precio_efectivo", "Calculado automático: Precio contado / transferencia."),
        ("stock_s / m / l / xl / xxl", "Unidades disponibles por talle estándar."),
        ("stock_unico", "Unidades en talle Único (gorras OS, gafas, antiparras, accesorios)."),
        ("otros_talles", "Para talles numéricos o especiales, formato talle:cantidad separados por coma (ej: 32/34:1, 36/38:1 o L/XL:1 o S/M:1)."),
        ("publicar", "'no' para cargar Pausado hasta subir fotos (recomendado) o 'si' para publicar directo."),
    ]
    for k, v in guide:
        ws2.append([k, v])
    ws2.column_dimensions["A"].width = 26
    ws2.column_dimensions["B"].width = 92

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


@app.route("/api/admin/import-template")
def api_admin_import_template():
    unauth = require_admin()
    if unauth:
        return unauth
    buf = _build_import_template_bytes()
    return send_file(
        buf,
        as_attachment=True,
        download_name="plantilla_productos_whip.xlsx",
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


def _clean_float(val, default=0.0):
    if val is None or val == "":
        return default
    if isinstance(val, (int, float)):
        return float(val)
    s = str(val).strip()
    if not s or s.startswith("="):
        return default
    s = re.sub(r"[^\d.,-]", "", s)
    if "," in s and "." in s:
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        if re.search(r",\d{1,2}$", s):
            s = s.replace(",", ".")
        else:
            s = s.replace(",", "")
    try:
        return float(s)
    except ValueError:
        return default


def _clean_int(val, default=0):
    f = _clean_float(val, None)
    if f is None:
        return default
    return int(round(f))


def _clean_bool(val, default=False):
    s = str(val or "").strip().lower()
    if not s:
        return default
    return s in ("si", "sí", "s", "true", "1", "yes", "usado", "outlet")


def _parse_otros_talles(raw_val):
    """Parsea cadenas tipo '32/34:1, 36/38:2' o 'L/XL:1' en lista de tuplas [(talle, stock)]."""
    s = str(raw_val or "").strip()
    if not s:
        return []
    out = []
    for part in re.split(r"[,;]+", s):
        part = part.strip()
        if not part:
            continue
        if ":" in part:
            sz, q_str = part.split(":", 1)
            sz = sz.strip()
            qty = max(0, _clean_int(q_str.strip(), 0))
        else:
            sz = part
            qty = 1
        if sz:
            out.append((sz[:20], qty))
    return out


def _unique_sku(candidate_sku, used_skus):
    base = re.sub(r"[^A-Z0-9/-]+", "", candidate_sku.upper())[:72] or "WHIP-SKU"
    sku = base
    counter = 2
    while sku in used_skus or ProductVariant.query.filter_by(sku=sku).first() is not None:
        sku = f"{base[:68]}-{counter}"
        counter += 1
    used_skus.add(sku)
    return sku


@app.route("/api/admin/import-products", methods=["POST"])
def api_admin_import_products():
    unauth = require_admin()
    if unauth:
        return unauth

    file = request.files.get("file")
    if not file or not file.filename:
        return jsonify({"ok": False, "error": "Seleccioná un archivo .xlsx o .csv."}), 400

    ext = os.path.splitext(file.filename)[1].lower()
    rows = []

    try:
        if ext == ".xlsx":
            import openpyxl

            wb = openpyxl.load_workbook(file, data_only=True)
            ws = wb.active
            raw_rows = list(ws.iter_rows(values_only=True))
            if not raw_rows:
                return jsonify({"ok": False, "error": "El archivo Excel está vacío."}), 400
            header_idx = 0
            for i, cand in enumerate(raw_rows[:10]):
                norm_cand = [re.sub(r"[^a-z0-9_]+", "_", str(h or "").strip().lower()).strip("_") for h in cand]
                if "nombre" in norm_cand or "nombre_modelo" in norm_cand:
                    header_idx = i
                    break
            headers = [re.sub(r"[^a-z0-9_]+", "_", str(h or "").strip().lower()).strip("_") for h in raw_rows[header_idx]]
            for r in raw_rows[header_idx + 1 :]:
                if not any(cell is not None and str(cell).strip() != "" for cell in r):
                    continue
                rows.append({headers[i]: (r[i] if i < len(r) else "") for i in range(len(headers))})
        elif ext == ".csv":
            raw_text = file.read().decode("utf-8-sig", errors="replace")
            sample = raw_text[:2048]
            delimiter = ";" if sample.count(";") > sample.count(",") else ","
            reader = csv.DictReader(io.StringIO(raw_text), delimiter=delimiter)
            for r in reader:
                norm = {re.sub(r"[^a-z0-9_]+", "_", str(k or "").strip().lower()).strip("_"): v for k, v in r.items()}
                if any(str(v or "").strip() for v in norm.values()):
                    rows.append(norm)
        else:
            return jsonify({"ok": False, "error": "Formato no soportado. Subí un archivo .xlsx o .csv."}), 400
    except Exception as exc:
        return jsonify({"ok": False, "error": f"No se pudo leer el archivo: {exc}"}), 400

    if not rows:
        return jsonify({"ok": False, "error": "No se encontraron filas con productos en el archivo."}), 400

    cat_map = {
        "casco": "cascos",
        "cascos": "cascos",
        "indumentaria": "indumentaria",
        "ropa": "indumentaria",
        "antiparra": "antiparras",
        "antiparras": "antiparras",
        "gafa": "antiparras",
        "gafas": "antiparras",
        "gafas_antiparras": "antiparras",
    }

    created = 0
    created_variants = 0
    errors = []
    ts_base = int(time.time())
    used_skus = set()

    try:
        for idx, r in enumerate(rows, start=2):
            name = str(r.get("nombre") or r.get("nombre_modelo") or "").strip()
            if not name or name.upper() == "TOTAL":
                continue

            brand = str(r.get("marca") or "Whip").strip() or "Whip"
            cat_raw = re.sub(r"[^a-z]+", "_", str(r.get("categoria") or "cascos").strip().lower()).strip("_")
            cat_slug = cat_map.get(cat_raw, "cascos")
            cat = Category.query.filter_by(slug=cat_slug).first() or Category.query.first()

            sub_raw = str(r.get("subcategoria") or "").strip().lower()
            subcategory = ""
            if cat_slug == "indumentaria":
                if "casual" in sub_raw or "informal" in sub_raw:
                    subcategory = "casual"
                elif sub_raw:
                    subcategory = "competicion"

            # Cálculo de precio: usa precio_3_sin_interes / precio_lista directo
            price = _clean_int(r.get("precio_3_sin_interes") or r.get("precio_3_cuotas") or r.get("precio_lista") or r.get("precio"), 0)
            local_list_val = _clean_int(r.get("precio_lista_local"), 0)
            local_list_price = local_list_val if local_list_val > 0 else None
            costo_neto = _clean_float(r.get("costo_neto"), 0.0)
            iva_pct = _clean_float(r.get("iva_pct"), 0.0)
            costo_compra = _clean_float(r.get("costo_compra"), 0.0)
            if costo_compra <= 0 and costo_neto > 0:
                costo_compra = costo_neto * (1.0 + iva_pct / 100.0)
            margen_pct = _clean_float(r.get("margen_pct"), 0.0)

            if price <= 0 and costo_compra > 0:
                price = int(round(costo_compra * (1.0 + margen_pct / 100.0)))

            if price <= 0:
                errors.append(f"Fila {idx} ({name}): precio_lista inválido.")
                continue

            dto_ef_pct = _clean_float(r.get("dto_efectivo_pct"), 15.0)
            cash_price_val = _clean_int(r.get("precio_efectivo"), 0)
            if cash_price_val <= 0 and 0 < dto_ef_pct < 95:
                cash_price_val = int(round(price * (1.0 - dto_ef_pct / 100.0)))

            cash_price = cash_price_val if 0 < cash_price_val < price else None
            compare_val = _clean_int(r.get("precio_tachado"), 0)
            compare_at_price = compare_val if compare_val > price else None
            transfer_discount = (
                max(1, min(90, round((1 - cash_price / price) * 100)))
                if cash_price and price > cash_price
                else 15
            )

            color = str(r.get("color") or "Único").strip() or "Único"
            is_outlet = _clean_bool(r.get("outlet"), False)
            is_active = _clean_bool(r.get("publicar"), False)

            slug_base = re.sub(r"[^a-z0-9]+", "-", f"{brand}-{name}-{color}".lower()).strip("-")[:135]
            slug = f"{slug_base}-{str(ts_base)[-4:]}-{idx}"

            cod_base = re.sub(r"[^A-Z0-9-]+", "", str(r.get("codigo_base") or "").strip().upper())
            brand_code = re.sub(r"[^A-Z0-9]+", "", brand[:3].upper()) or "WHP"
            sku_prefix = f"{brand_code}-{cod_base}" if cod_base else f"{brand_code}-{str(ts_base)[-4:]}{idx}"

            default_img = "/static/images/cat-gafas.jpg" if cat_slug == "antiparras" else (
                "/static/images/cat-indumentaria.jpg" if cat_slug == "indumentaria" else "/static/images/cat-cascos.jpg"
            )

            specs = {"Condición": "Usado" if is_outlet else "Nuevo", "Color": color}
            if subcategory:
                specs["Línea"] = "Casual / Informal" if subcategory == "casual" else "Competición / MX"

            prod = Product(
                name=name[:150],
                slug=slug[:160],
                brand=brand[:80],
                category=cat,
                subcategory=subcategory,
                price=price,
                local_list_price=local_list_price,
                cash_price=cash_price,
                compare_at_price=compare_at_price,
                transfer_discount=transfer_discount,
                is_active=is_active,
                is_featured=False,
                is_outlet=is_outlet,
                description="",
                images_json=[default_img],
                specs_json=specs,
            )
            db.session.add(prod)
            db.session.flush()

            st_s = max(0, _clean_int(r.get("stock_s"), 0))
            st_m = max(0, _clean_int(r.get("stock_m"), 0))
            st_l = max(0, _clean_int(r.get("stock_l"), 0))
            st_xl = max(0, _clean_int(r.get("stock_xl"), 0))
            st_xxl = max(0, _clean_int(r.get("stock_xxl"), 0))
            st_u = max(0, _clean_int(r.get("stock_unico"), 0))
            extra_sizes = _parse_otros_talles(r.get("otros_talles"))

            std_sum = st_s + st_m + st_l + st_xl + st_xxl
            if extra_sizes and std_sum == 0 and st_u == 0:
                sizes_to_create = extra_sizes
            elif cat_slug == "antiparras" or (st_u > 0 and std_sum == 0 and not extra_sizes):
                sizes_to_create = [("Único", st_u)]
            else:
                sizes_to_create = [("S", st_s), ("M", st_m), ("L", st_l), ("XL", st_xl)]
                if st_xxl > 0:
                    sizes_to_create.append(("XXL", st_xxl))
                if st_u > 0:
                    sizes_to_create.append(("Único", st_u))
                sizes_to_create.extend(extra_sizes)

            for size_lbl, st_qty in sizes_to_create:
                sku_size = "U" if size_lbl == "Único" else re.sub(r"[^A-Z0-9]+", "", size_lbl.upper())
                cand_sku = f"{sku_prefix}-{sku_size}"
                final_sku = _unique_sku(cand_sku, used_skus)
                v = ProductVariant(
                    product_id=prod.id,
                    size=size_lbl,
                    color=color[:60],
                    sku=final_sku,
                    stock=st_qty,
                )
                db.session.add(v)
                db.session.flush()
                created_variants += 1
                if st_qty > 0:
                    record_stock_movement(v, st_qty, "INGRESO", reason="Importación masiva desde Excel")

            created += 1

        db.session.commit()
        return jsonify({"ok": True, "created": created, "variants": created_variants, "errors": errors})
    except Exception as exc:
        db.session.rollback()
        return jsonify({"ok": False, "error": f"Error durante la importación: {exc}"}), 500


def _revert_order_cash_movements(order):
    """Revierte movimientos de caja asociados a una venta anulada si aún no se revirtieron."""
    linked_movs = CashMovement.query.filter_by(order_id=order.id, movement_type="VENTA").all()
    if not linked_movs:
        return
    already_reverted = CashMovement.query.filter_by(order_id=order.id, movement_type="EGRESO").first()
    open_session = CashSession.query.filter_by(status="OPEN").order_by(CashSession.id.desc()).first()
    for mov in linked_movs:
        if open_session and mov.session_id == open_session.id:
            db.session.delete(mov)
        elif open_session and mov.payment_method == "EFECTIVO" and not already_reverted:
            db.session.add(
                CashMovement(
                    session_id=open_session.id,
                    order_id=order.id,
                    movement_type="EGRESO",
                    payment_method="EFECTIVO",
                    amount=mov.amount,
                    description=f"Anulación Venta #{order.order_number} (turno anterior)",
                )
            )


@app.route("/api/admin/order/<int:order_id>", methods=["PATCH"])
def api_admin_update_order(order_id):
    unauth = require_admin()
    if unauth:
        return unauth
    order = Order.query.filter_by(id=order_id).with_for_update().first()
    if not order:
        return jsonify({"ok": False, "error": "Pedido no encontrado"}), 404

    data = request.get_json(silent=True) or {}
    if "payment_status" in data:
        new_pay = str(data["payment_status"] or "").strip().upper()
        if new_pay not in ("PENDING", "PAID", "CANCELLED"):
            return jsonify({"ok": False, "error": "Estado de pago inválido."}), 400
        order.payment_status = new_pay
        if new_pay == "PAID":
            _deduct_order_stock_if_needed(order, "Pago confirmado manualmente Pedido")
        elif new_pay == "CANCELLED":
            _restore_order_stock_if_needed(order, "Cancelación manual Pedido")
            _revert_order_cash_movements(order)

    if "shipping_status" in data:
        new_ship = str(data["shipping_status"] or "").strip().upper()
        if new_ship not in ("UNFULFILLED", "PREPARING", "SHIPPED", "DELIVERED"):
            return jsonify({"ok": False, "error": "Estado de envío inválido."}), 400
        order.shipping_status = new_ship

    if "tracking_code" in data:
        order.tracking_code = str(data["tracking_code"] or "").strip()[:80]
        if order.tracking_code and order.shipping_status in ("UNFULFILLED", "PREPARING"):
            order.shipping_status = "SHIPPED"

    db.session.commit()
    return jsonify({"ok": True, "order": order.to_dict()})


@app.route("/api/admin/order/<int:order_id>", methods=["DELETE"])
def api_admin_delete_order(order_id):
    unauth = require_admin()
    if unauth:
        return unauth
    order = Order.query.filter_by(id=order_id).with_for_update().first()
    if not order:
        return jsonify({"ok": False, "error": "Pedido no encontrado"}), 404

    order_num = order.order_number
    if order.payment_status != "CANCELLED":
        _restore_order_stock_if_needed(order, "Eliminación Pedido")
        _revert_order_cash_movements(order)

    db.session.flush()
    StockMovement.query.filter_by(order_id=order.id).update({"order_id": None}, synchronize_session=False)
    CashMovement.query.filter_by(order_id=order.id).update({"order_id": None}, synchronize_session=False)
    db.session.delete(order)
    db.session.commit()
    return jsonify({"ok": True, "deleted_id": order_id, "order_number": order_num})


@app.route("/api/admin/order/<int:order_id>/restore-stock", methods=["POST"])
def api_admin_restore_stock(order_id):
    unauth = require_admin()
    if unauth:
        return unauth
    order = Order.query.filter_by(id=order_id).with_for_update().first()
    if not order:
        return jsonify({"ok": False, "error": "Pedido no encontrado"}), 404
    if order.payment_status == "CANCELLED" and not order.stock_deducted:
        return jsonify({"ok": True, "order": order.to_dict()})

    _restore_order_stock_if_needed(order, "Anulación Pedido")
    order.payment_status = "CANCELLED"
    _revert_order_cash_movements(order)

    db.session.commit()
    return jsonify({"ok": True, "order": order.to_dict()})


@app.route("/api/admin/order/<int:order_id>/andreani-create", methods=["POST"])
def api_admin_order_andreani_create(order_id):
    unauth = require_admin()
    if unauth:
        return unauth
    order = db.session.get(Order, order_id)
    if not order:
        return jsonify({"ok": False, "error": "Pedido no encontrado."}), 404
    if order.payment_status == "CANCELLED":
        return jsonify({"ok": False, "error": "No se puede crear envío para un pedido anulado."}), 400
    if (order.shipping_option or "").upper() == "RETIRO_LOCAL":
        return jsonify({"ok": False, "error": "Este pedido es Retiro en sucursal, no requiere envío por Andreani."}), 400

    data = request.get_json(silent=True) or {}
    dni_in = re.sub(r"\D", "", str(data.get("dni") or ""))
    if dni_in:
        order.customer_dni = dni_in[:20]

    old_pedido_id = (order.andreani_pedido_id or "").strip()
    res_info, err_msg = _create_andreani_wc_shipment(order, dni_override=dni_in)
    if err_msg:
        return jsonify({"ok": False, "error": err_msg}), 400

    order.andreani_pedido_id = res_info["pedido_id"][:100]
    if not order.tracking_code or order.tracking_code == old_pedido_id:
        order.tracking_code = res_info["pedido_id"][:80]
    if order.shipping_status == "UNFULFILLED":
        order.shipping_status = "PREPARING"
    db.session.commit()
    return jsonify(
        {
            "ok": True,
            "pedido_id": res_info["pedido_id"],
            "panel_url": res_info["panel_url"],
            "order": order.to_dict(),
        }
    )


@app.route("/api/admin/andreani/origin-branches", methods=["GET"])
def api_admin_andreani_origin_branches():
    unauth = require_admin()
    if unauth:
        return unauth

    current_code = _get_store_setting("andreani_origin_code", "") or os.environ.get("ANDREANI_SUCURSAL_ORIGEN", "").strip()
    current_name = _get_store_setting("andreani_origin_name", "")
    current_addr = _get_store_setting("andreani_origin_address", "")

    credential_id = os.environ.get("ANDREANI_CREDENTIAL_ID", "").strip()
    if not credential_id:
        return jsonify(
            {
                "ok": False,
                "configured": False,
                "current_code": current_code,
                "current_name": current_name,
                "current_address": current_addr,
                "error": "Falta configurar ANDREANI_CREDENTIAL_ID (activo en producción / Railway).",
            }
        ), 400

    try:
        sess = _get_andreani_wc_session(credential_id)
        req = UrlRequest(
            f"{ANDREANI_WC_BASE_URL}/api/v1/Branch/origin?postalCode={STORE_ORIGIN_CP}",
            headers={
                "Content-Type": "application/json",
                "Accept": "application/json",
                "X-Auth-Token": sess["access_token"],
                "User-Agent": "WhipStore/1.0 (AndreaniPyme)",
            },
        )
        with urlopen(req, timeout=8) as resp:
            raw = _json.loads(resp.read().decode("utf-8") or "{}")
        raw_list = ((raw.get("response") or {}) if isinstance(raw, dict) else {}).get("data") or []
        branches = []
        if isinstance(raw_list, list):
            for item in raw_list:
                fmt_b = _format_andreani_branch_item(item)
                if fmt_b:
                    branches.append(fmt_b)
        return jsonify(
            {
                "ok": True,
                "postal_code": STORE_ORIGIN_CP,
                "current_code": current_code,
                "current_name": current_name,
                "current_address": current_addr,
                "default_code": sess.get("default_branch_origin") or "",
                "branches": branches,
            }
        )
    except Exception as exc:
        return jsonify({"ok": False, "error": f"No se pudieron consultar los puntos de origen en Andreani: {exc}"}), 502


@app.route("/api/admin/andreani/origin-branch", methods=["POST"])
def api_admin_save_andreani_origin_branch():
    unauth = require_admin()
    if unauth:
        return unauth

    data = request.get_json(silent=True) or {}
    code = str(data.get("code") or "").strip()[:40]
    name = str(data.get("name") or "").strip()[:160]
    address = str(data.get("address") or "").strip()[:200]

    _set_store_setting("andreani_origin_code", code)
    _set_store_setting("andreani_origin_name", name if code else "")
    _set_store_setting("andreani_origin_address", address if code else "")
    db.session.commit()

    _ANDREANI_WC_CACHE["branch_origin"] = code or _ANDREANI_WC_CACHE.get("default_branch_origin") or ""
    _ANDREANI_QUOTE_CACHE.clear()

    # Sincronizar también en la cuenta de Andreani PyMEs (PATCH /api/v1/Settings/origin)
    synced_remote = False
    credential_id = os.environ.get("ANDREANI_CREDENTIAL_ID", "").strip()
    if credential_id:
        try:
            sess = _get_andreani_wc_session(credential_id)
            settings_body = {
                "calle": "",
                "numero": "",
                "piso": "",
                "localidad": "Santa Rosa",
                "provincia": "La Pampa",
                "codigoPostal": STORE_ORIGIN_CP,
                "remitente": "Whip Store",
                "sucursalAsignada": code,
            }
            s_req = UrlRequest(
                f"{ANDREANI_WC_BASE_URL}/api/v1/Settings/origin",
                data=_json.dumps(settings_body).encode("utf-8"),
                method="PATCH",
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "X-Auth-Token": sess["access_token"],
                    "User-Agent": "WhipStore/1.0 (AndreaniPyme)",
                },
            )
            with urlopen(s_req, timeout=8) as s_resp:
                s_resp.read()
            synced_remote = True
        except Exception as exc:
            print(f"Aviso sincronizando Settings/origin en Andreani: {exc}")

    return jsonify(
        {
            "ok": True,
            "synced_remote": synced_remote,
            "andreani_origin": {
                "code": code,
                "name": name if code else "",
                "address": address if code else "",
            },
        }
    )


# ---------------------------------------------------------------------------
# API POS LOCAL (/api/pos/*) — Punto de Venta, Caja Diaria e Historial Stock
# ---------------------------------------------------------------------------


@app.route("/api/pos/state")
def api_pos_state():
    unauth = require_admin()
    if unauth:
        return unauth

    products = Product.query.order_by(Product.is_active.desc(), Product.brand.asc(), Product.name.asc()).all()
    active_session = CashSession.query.filter_by(status="OPEN").order_by(CashSession.id.desc()).first()
    closed_sessions = CashSession.query.filter_by(status="CLOSED").order_by(CashSession.id.desc()).limit(10).all()
    recent_sales = Order.query.order_by(Order.id.desc()).limit(500).all()
    recent_movements = StockMovement.query.order_by(StockMovement.id.desc()).limit(80).all()

    low_stock = []
    for p in products:
        if not p.is_active:
            continue
        for v in p.variants:
            if v.stock <= 2:
                low_stock.append(
                    {
                        "product_id": p.id,
                        "product_name": p.name,
                        "brand": p.brand,
                        "variant_id": v.id,
                        "size": v.size,
                        "sku": v.sku,
                        "stock": v.stock,
                    }
                )
    low_stock.sort(key=lambda x: x["stock"])

    return jsonify(
        {
            "ok": True,
            "products": [p.to_dict() for p in products],
            "low_stock": low_stock,
            "active_session": active_session.to_dict(include_movements=True) if active_session else None,
            "closed_sessions": [s.to_dict(include_movements=False) for s in closed_sessions],
            "recent_sales": [o.to_dict() for o in recent_sales],
            "recent_movements": [m.to_dict() for m in recent_movements],
            "andreani_origin": {
                "code": _get_store_setting("andreani_origin_code", "") or os.environ.get("ANDREANI_SUCURSAL_ORIGEN", "").strip(),
                "name": _get_store_setting("andreani_origin_name", ""),
                "address": _get_store_setting("andreani_origin_address", ""),
            },
        }
    )


@app.route("/api/pos/lookup")
def api_pos_lookup():
    """Búsqueda rápida para lector de código de barras (SKU exacto o parcial)."""
    unauth = require_admin()
    if unauth:
        return unauth

    code = (request.args.get("code") or "").strip()
    if not code:
        return jsonify({"ok": False, "error": "Código vacío."}), 400

    variant = ProductVariant.query.filter(ProductVariant.sku.ilike(code)).first()
    if not variant:
        variant = ProductVariant.query.filter(ProductVariant.sku.ilike(f"%{code}%")).first()
    if not variant or not variant.product:
        return jsonify({"ok": False, "error": f"No se encontró ningún producto con código/SKU '{code}'."}), 404

    return jsonify(
        {
            "ok": True,
            "variant": variant.to_dict(),
            "product": variant.product.to_dict(),
        }
    )


@app.route("/api/pos/sales", methods=["POST"])
def api_pos_create_sale():
    unauth = require_admin()
    if unauth:
        return unauth

    data = request.get_json(silent=True) or {}
    items_req = data.get("items") or []
    if not items_req:
        return jsonify({"ok": False, "error": "Agregá al menos un producto al ticket."}), 400

    channel = (data.get("channel") or "LOCAL").upper()
    if channel not in ("LOCAL", "WHATSAPP", "INSTAGRAM"):
        channel = "LOCAL"

    payment_method = (data.get("payment_method") or "EFECTIVO").upper()
    if payment_method not in ("EFECTIVO", "TRANSFERENCIA", "DEBITO", "CREDITO", "MERCADOPAGO"):
        payment_method = "EFECTIVO"

    customer_name = (data.get("customer_name") or "").strip() or "Cliente Mostrador"
    customer_phone = (data.get("customer_phone") or "").strip() or "-"
    notes = (data.get("notes") or "").strip()

    try:
        merged_qty, items_err = _normalize_cart_items(items_req, max_distinct=50, max_qty_per_variant=50)
        if items_err:
            return jsonify({"ok": False, "error": items_err}), 400

        price_overrides = {}
        for item in items_req:
            if isinstance(item, dict) and item.get("unit_price"):
                try:
                    up = int(item["unit_price"])
                    if up > 0:
                        price_overrides[int(item["variant_id"])] = up
                except (TypeError, ValueError, KeyError):
                    pass

        locked_variants = (
            ProductVariant.query.filter(ProductVariant.id.in_(sorted(merged_qty.keys())))
            .order_by(ProductVariant.id.asc())
            .with_for_update()
            .all()
        )
        variant_map = {v.id: v for v in locked_variants}

        price_mode = str(data.get("price_mode") or "").strip().upper()
        apply_transfer_discount = bool(data.get("apply_transfer_discount", False))
        if price_mode not in ("CASH", "LIST_LOCAL", "INSTALLMENTS_3"):
            price_mode = "CASH" if apply_transfer_discount else "INSTALLMENTS_3"

        subtotal = 0
        order_items_to_create = []

        for variant_id in sorted(merged_qty.keys()):
            qty = merged_qty[variant_id]
            variant = variant_map.get(variant_id)
            if not variant or not variant.product:
                db.session.rollback()
                return jsonify({"ok": False, "error": "Variante no encontrada."}), 404

            if variant.stock < qty:
                db.session.rollback()
                return (
                    jsonify(
                        {
                            "ok": False,
                            "error": f"Stock insuficiente para {variant.product.name} ({variant.size}). Disponible: {variant.stock}.",
                        }
                    ),
                    409,
                )

            if price_mode == "CASH":
                default_unit = variant.product.transfer_price
            elif price_mode == "LIST_LOCAL":
                default_unit = variant.product.local_list_price or variant.product.price
            else:
                default_unit = variant.product.price

            unit_price = price_overrides.get(variant_id, default_unit)
            subtotal += unit_price * qty
            order_items_to_create.append((variant, qty, unit_price))

        manual_discount = max(0, int(data.get("discount_amount") or 0))
        discount_amount = min(subtotal, manual_discount)
        total = max(0, subtotal - discount_amount)

        last_order = Order.query.order_by(Order.order_number.desc()).with_for_update().first()
        next_number = (last_order.order_number + 1) if last_order else 1001

        new_order = Order(
            order_number=next_number,
            customer_name=customer_name,
            customer_email="mostrador@whip-helmets.com.ar",
            customer_phone=customer_phone,
            shipping_address="Retiro en Local / Showroom",
            postal_code="-",
            city="Local Whip",
            province="Argentina",
            payment_method=payment_method,
            payment_status="PAID",
            shipping_status="DELIVERED" if channel == "LOCAL" else "PREPARING",
            channel=channel,
            notes=notes,
            subtotal=subtotal,
            discount_amount=discount_amount,
            shipping_cost=0,
            total=total,
        )
        db.session.add(new_order)
        db.session.flush()

        for variant, qty, unit_price in order_items_to_create:
            variant.stock -= qty
            db.session.add(
                OrderItem(
                    order_id=new_order.id,
                    variant_id=variant.id,
                    product_name=variant.product.name,
                    variant_label=f"Talle {variant.size} · {variant.color}",
                    image_url=(variant.product.images_json or ["/static/images/cat-cascos.jpg"])[0],
                    quantity=qty,
                    unit_price=unit_price,
                )
            )
            record_stock_movement(
                variant,
                -qty,
                "VENTA_LOCAL",
                reason=f"Venta {channel} #{new_order.order_number} ({payment_method})",
                order_id=new_order.id,
            )

        # Registrar ingreso en la caja abierta (si existe una sesión abierta)
        active_session = CashSession.query.filter_by(status="OPEN").order_by(CashSession.id.desc()).first()
        if active_session:
            pay_ref = (data.get("payment_ref") or "").strip()
            ref_suffix = f" · Comp: {pay_ref}" if pay_ref else ""
            db.session.add(
                CashMovement(
                    session_id=active_session.id,
                    order_id=new_order.id,
                    movement_type="VENTA",
                    payment_method=payment_method,
                    amount=total,
                    description=f"Venta #{new_order.order_number} · {customer_name} ({channel}){ref_suffix}",
                )
            )

        db.session.commit()
        return jsonify({"ok": True, "order": new_order.to_dict(), "cash_recorded": bool(active_session)})
    except Exception as exc:
        db.session.rollback()
        return jsonify({"ok": False, "error": f"Error al registrar venta: {exc}"}), 500


@app.route("/api/pos/cash/open", methods=["POST"])
def api_pos_cash_open():
    unauth = require_admin()
    if unauth:
        return unauth

    existing = CashSession.query.filter_by(status="OPEN").first()
    if existing:
        return jsonify({"ok": False, "error": "Ya hay una caja abierta."}), 409

    data = request.get_json(silent=True) or {}
    opening_amount = max(0, int(data.get("opening_amount") or 0))
    notes = (data.get("notes") or "").strip()

    new_session = CashSession(opening_amount=opening_amount, notes=notes, status="OPEN")
    db.session.add(new_session)
    db.session.commit()
    return jsonify({"ok": True, "session": new_session.to_dict(include_movements=True)})


@app.route("/api/pos/cash/movement", methods=["POST"])
def api_pos_cash_movement():
    unauth = require_admin()
    if unauth:
        return unauth

    active_session = CashSession.query.filter_by(status="OPEN").order_by(CashSession.id.desc()).first()
    if not active_session:
        return jsonify({"ok": False, "error": "Abrí la caja antes de registrar movimientos."}), 400

    data = request.get_json(silent=True) or {}
    movement_type = (data.get("movement_type") or "EGRESO").upper()
    if movement_type not in ("INGRESO", "EGRESO"):
        return jsonify({"ok": False, "error": "Tipo de movimiento inválido."}), 400

    amount = int(data.get("amount") or 0)
    if amount <= 0:
        return jsonify({"ok": False, "error": "Ingresá un monto mayor a 0."}), 400

    payment_method = (data.get("payment_method") or "EFECTIVO").upper()
    description = (data.get("description") or "").strip() or ("Ingreso manual" if movement_type == "INGRESO" else "Gasto / retiro")

    mov = CashMovement(
        session_id=active_session.id,
        movement_type=movement_type,
        payment_method=payment_method,
        amount=amount,
        description=description,
    )
    db.session.add(mov)
    db.session.commit()
    return jsonify({"ok": True, "session": active_session.to_dict(include_movements=True)})


@app.route("/api/pos/cash/close", methods=["POST"])
def api_pos_cash_close():
    unauth = require_admin()
    if unauth:
        return unauth

    active_session = CashSession.query.filter_by(status="OPEN").order_by(CashSession.id.desc()).first()
    if not active_session:
        return jsonify({"ok": False, "error": "No hay ninguna caja abierta."}), 400

    data = request.get_json(silent=True) or {}
    closing_amount = max(0, int(data.get("closing_amount") or 0))
    notes = (data.get("notes") or "").strip()

    summary = active_session.summary()
    active_session.expected_cash = summary["expected_cash"]
    active_session.closing_amount = closing_amount
    if notes:
        active_session.notes = (active_session.notes + " | " + notes).strip(" |")
    active_session.status = "CLOSED"
    active_session.closed_at = datetime.utcnow()

    db.session.commit()
    return jsonify({"ok": True, "session": active_session.to_dict(include_movements=True)})


@app.route("/api/pos/stock-movement", methods=["POST"])
def api_pos_stock_movement():
    unauth = require_admin()
    if unauth:
        return unauth

    data = request.get_json(silent=True) or {}
    variant_id = int(data.get("variant_id") or 0)
    delta = int(data.get("quantity_delta") or 0)
    movement_type = (data.get("movement_type") or "INGRESO").upper()
    reason = (data.get("reason") or "").strip()

    if delta == 0:
        return jsonify({"ok": False, "error": "La cantidad no puede ser 0."}), 400

    variant = db.session.get(ProductVariant, variant_id)
    if not variant:
        return jsonify({"ok": False, "error": "Variante no encontrada."}), 404

    if variant.stock + delta < 0:
        return jsonify({"ok": False, "error": f"No podés descontar más del stock actual ({variant.stock})."}), 400

    variant.stock += delta
    record_stock_movement(
        variant,
        delta,
        movement_type if movement_type in ("INGRESO", "AJUSTE", "DEVOLUCION") else "AJUSTE",
        reason=reason or "Movimiento desde POS Local",
    )
    db.session.commit()
    return jsonify({"ok": True, "variant": variant.to_dict()})


if __name__ == "__main__":
    app.run(host="0.0.0.0", debug=os.environ.get("FLASK_DEBUG") == "1", port=5000)
