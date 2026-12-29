#!/usr/bin/env python3
"""Package a Nexus WebGL/Wasm app into iOS (Xcode/Swift) and Android (Gradle/Kotlin) native shells."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES_DIR = ROOT / "templates" / "mobile_app"
NATIVE_TEMPLATES_DIR = ROOT / "templates" / "mobile_app_native"


def find_xu_compiler() -> Path:
    env_xu = os.environ.get("XU", "").strip()
    if env_xu:
        p = Path(env_xu)
        if p.is_file():
            return p
    sibling = ROOT.parent / "xu" / "bin" / "xu"
    if sibling.is_file():
        return sibling
    which = shutil.which("xu")
    if which:
        return Path(which)
    raise SystemExit("Xu compiler not found; set XU environment variable")


def find_xu_root(xu_bin: Path) -> Path:
    env_root = os.environ.get("XU_ROOT", "").strip()
    if env_root and (Path(env_root) / "src" / "ui" / "host" / "phone").is_dir():
        return Path(env_root)
    cand = xu_bin.resolve().parent.parent
    if (cand / "src" / "ui" / "host" / "phone").is_dir():
        return cand
    raise SystemExit("XU_ROOT with src/ui/host/phone not found; set XU_ROOT")


def _safe_clean_out_dir(out_dir: Path) -> None:
    resolved = out_dir.resolve()
    forbidden = {Path("/").resolve(), Path.home().resolve(), ROOT.resolve(), ROOT.parent.resolve()}
    if resolved in forbidden:
        raise SystemExit(f"Refusing to delete unsafe output directory: {resolved}")
    if out_dir.exists():
        shutil.rmtree(out_dir)


def compile_xu_phone_object(xu_app: Path, target: str, native_dir: Path) -> None:
    xu_bin = find_xu_compiler()
    xu_root = find_xu_root(xu_bin)
    native_dir.mkdir(parents=True, exist_ok=True)
    xuobj = native_dir / "app.xuobj"
    obj_out = native_dir / "app.o"

    if target == "android-arm64":
        base_target = "linux-arm64"
        convert_cmd = "_elf_o"
        extra_args = ["--chip", "cortex-a53"]
    elif target == "ios-simulator-arm64":
        base_target = "macos-arm64"
        convert_cmd = "_ios_sim_o"
        extra_args = []
    else:
        base_target = "macos-arm64"
        convert_cmd = "_ios_o"
        extra_args = []

    env = os.environ.copy()
    env["XU_ROOT"] = str(xu_root)
    env["XU_STDLIB_ROOT"] = str(xu_root / "src")
    env["XU_PHONE_NATIVE_TARGET"] = target
    xupath_parts = [str(xu_root / "src"), str(xu_root / "packages"), str(ROOT.parent)]
    existing_xp = env.get("XUPATH", "").strip()
    if existing_xp:
        xupath_parts.append(existing_xp)
    env["XUPATH"] = os.pathsep.join(xupath_parts)

    # Walk upward to find the nearest module root containing xu.xun
    mod_root = xu_app if xu_app.is_dir() else xu_app.parent
    while mod_root != mod_root.parent and not (mod_root / "xu.xun").is_file():
        mod_root = mod_root.parent

    subprocess.run(
        [str(xu_bin), "build", str(xu_app), "--target", base_target, *extra_args, "--_phone-object", "-o", str(xuobj)],
        cwd=str(mod_root),
        env=env,
        check=True,
    )
    subprocess.run([str(xu_bin), convert_cmd, str(xuobj), str(obj_out)], cwd=str(mod_root), env=env, check=True)
    if xuobj.is_file():
        xuobj.unlink()
    host_src = xu_root / "src" / "ui" / "host" / "phone"
    host_dst = native_dir / "host" / "phone"
    host_dst.mkdir(parents=True, exist_ok=True)
    for fname in ("game.h", "phone.h", "game_runtime.cc", "game_context.S", "runtime.cc"):
        shutil.copy2(host_src / fname, host_dst / fname)
    shutil.copy2(NATIVE_TEMPLATES_DIR / "common" / "nexus_mobile_ffi.h", native_dir / "nexus_mobile_ffi.h")


def write_mobile_runtime_config(dst_dir: Path, cfg: dict, app_id: str) -> None:
    dst_dir.mkdir(parents=True, exist_ok=True)
    rt_cfg = generate_runtime_config(cfg)
    rt_cfg["app_id"] = app_id
    (dst_dir / "mobile_runtime_config.json").write_text(
        json.dumps(rt_cfg, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def build_ios_native_project(
    cfg: dict,
    xu_app: Path,
    out_dir: Path,
    *,
    do_build: bool = False,
    icon_path: Path | None = None,
    ios_team_id: str | None = None,
    ios_free_signing: bool = False,
    ios_sim: bool = False,
) -> dict:
    ios_tpl = TEMPLATES_DIR / "ios"
    ios_nat = NATIVE_TEMPLATES_DIR / "ios"
    target_name = sanitize_target_name(cfg.get("app_name", "NexusApp"))
    bundle_id = str(cfg["ios_bundle_id"])
    bundle_prefix = bundle_id.rsplit(".", 1)[0] if "." in bundle_id else bundle_id
    team_id = str((ios_team_id if ios_team_id is not None else cfg.get("ios_team_id", "")) or "").strip()
    team_lines: list[str] = []
    if team_id:
        team_lines.append(f'        DEVELOPMENT_TEAM: "{team_id}"')
        team_lines.append('        CODE_SIGN_STYLE: "Automatic"')
    team_line = "\n".join(team_lines)
    device_family = "1,2" if bool(cfg.get("supports_ipad", True)) else "1"

    mapping = {
        "__APP_NAME__": target_name,
        "__BUNDLE_PREFIX__": bundle_prefix,
        "__IOS_BUNDLE_ID__": bundle_id,
        "__IOS_MIN_OS__": str(cfg.get("ios_min_os", "15.0")),
        "__APP_VERSION__": str(cfg.get("app_version", "1.0.0")),
        "__BUILD_NUMBER__": str(int(cfg.get("build_number", 1))),
        "__DEVICE_FAMILY__": device_family,
        "__TEAM_ID_LINE__": team_line,
        "__UNLOCK_PRODUCT_ID__": str(cfg.get("unlock_product_id", "")),
    }

    _safe_clean_out_dir(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    render_template(ios_nat / "project.yml.tmpl", out_dir / "project.yml", mapping)
    sk_dir = out_dir / "StoreKit"
    sk_dir.mkdir(parents=True, exist_ok=True)
    (sk_dir / "Products.storekit").write_text(generate_storekit_config(cfg), encoding="utf-8")

    src_out = out_dir / "Sources"
    src_out.mkdir(parents=True, exist_ok=True)
    excluded_ios = {"NexusWebViewController.swift", "NexusAssetSchemeHandler.swift", "AppDelegate.swift", "SceneDelegate.swift"}
    for swift_file in sorted((ios_tpl / "Sources").glob("*.swift")):
        if swift_file.name not in excluded_ios:
            shutil.copy2(swift_file, src_out / swift_file.name)
    for nat_file in sorted((ios_nat / "Sources").iterdir()):
        if nat_file.is_file():
            shutil.copy2(nat_file, src_out / nat_file.name)

    compile_xu_phone_object(xu_app, "ios-simulator-arm64" if ios_sim else "ios-arm64", out_dir / "Native")

    app_dir = out_dir / "App"
    app_dir.mkdir(parents=True, exist_ok=True)
    assets_dst = app_dir / "Assets.xcassets"
    shutil.copytree(ios_tpl / "App" / "Assets.xcassets", assets_dst, dirs_exist_ok=True)
    has_launch_color = generate_ios_assets(assets_dst, icon_path)
    generate_ios_localizations(cfg, app_dir / "Resources")
    write_mobile_runtime_config(app_dir / "www", cfg, bundle_id)

    (app_dir / "Info.plist").write_text(generate_ios_info_plist(cfg, has_launch_color=has_launch_color), encoding="utf-8")
    (app_dir / "PrivacyInfo.xcprivacy").write_text(generate_ios_privacy_manifest(cfg), encoding="utf-8")
    ent_cfg = dict(cfg)
    if ios_free_signing:
        ent_cfg["enable_icloud_save"] = False
        ent_cfg["enable_game_center"] = False
    (app_dir / f"{target_name}.entitlements").write_text(generate_ios_entitlements_plist(ent_cfg), encoding="utf-8")
    for plist_name in ("Info.plist", "PrivacyInfo.xcprivacy", f"{target_name}.entitlements"):
        ET.parse(app_dir / plist_name)

    result: dict[str, object] = {
        "platform": "ios",
        "mode": "native",
        "project_dir": str(out_dir),
        "target_name": target_name,
        "bundle_id": bundle_id,
    }
    xcodegen = shutil.which("xcodegen")
    if xcodegen:
        subprocess.run([xcodegen, "generate"], cwd=str(out_dir), check=True)
        result["xcodeproj"] = str(out_dir / f"{target_name}.xcodeproj")
    if do_build and xcodegen:
        derived = out_dir / ".derived"
        subprocess.run(
            [
                "xcodebuild", "-project", f"{target_name}.xcodeproj", "-scheme", target_name,
                "-sdk", "iphonesimulator", "-destination", "generic/platform=iOS Simulator",
                "-configuration", "Debug", "-derivedDataPath", str(derived), "CODE_SIGNING_ALLOWED=NO", "build",
            ],
            cwd=str(out_dir), check=True,
        )
        result["app_bundle"] = str(derived / "Build" / "Products" / "Debug-iphonesimulator" / f"{target_name}.app")
    return result


def build_android_native_project(
    cfg: dict,
    xu_app: Path,
    out_dir: Path,
    *,
    do_build: bool = False,
    icon_path: Path | None = None,
) -> dict:
    and_tpl = TEMPLATES_DIR / "android"
    and_nat = NATIVE_TEMPLATES_DIR / "android"
    app_name = sanitize_target_name(cfg.get("app_name", "NexusApp"))
    app_id = str(cfg["android_application_id"])
    pkg_rel = Path(*app_id.split("."))
    is_trial = int(cfg.get("monetization_mode", 0)) == 1
    billing_perm = '    <uses-permission android:name="com.android.vending.BILLING" />\n' if is_trial else ""
    gyro_feat = (
        '    <uses-feature android:name="android.hardware.sensor.gyroscope" android:required="false" />\n'
        if bool(cfg.get("enable_gyro_parallax", True))
        else ""
    )
    supports_tablet = "true" if bool(cfg.get("android_supports_tablet", True)) else "false"
    play_games_id = str(cfg.get("play_games_app_id", "") or "").strip() or "0"
    jni_id = app_id.replace("_", "_1").replace(".", "_")
    pkg_path = app_id.replace(".", "/")

    mapping = {
        "__APP_NAME__": app_name,
        "__ANDROID_APP_ID__": app_id,
        "__ANDROID_APP_ID_JNI__": jni_id,
        "__ANDROID_APP_PATH__": pkg_path,
        "__ANDROID_MIN_SDK__": str(int(cfg.get("android_min_sdk", 26))),
        "__ANDROID_TARGET_SDK__": str(int(cfg.get("android_target_sdk", 35))),
        "__APP_VERSION__": str(cfg.get("app_version", "1.0.0")),
        "__BUILD_NUMBER__": str(int(cfg.get("build_number", 1))),
        "__BILLING_PERMISSION__": billing_perm,
        "__GYRO_FEATURE__": gyro_feat,
        "__NATIVE_CONFIG_CHANGES__": "|fontScale|locale|layoutDirection",
        "__SUPPORTS_TABLET__": supports_tablet,
        "__PLAY_GAMES_APP_ID__": play_games_id,
    }

    _safe_clean_out_dir(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    render_template(and_tpl / "settings.gradle.kts.tmpl", out_dir / "settings.gradle.kts", mapping)
    render_template(and_tpl / "build.gradle.kts.tmpl", out_dir / "build.gradle.kts", mapping)
    render_template(and_tpl / "gradle.properties.tmpl", out_dir / "gradle.properties", mapping)
    render_template(
        and_tpl / "gradle" / "wrapper" / "gradle-wrapper.properties.tmpl",
        out_dir / "gradle" / "wrapper" / "gradle-wrapper.properties",
        mapping,
    )
    render_template(and_nat / "app" / "build.gradle.kts.tmpl", out_dir / "app" / "build.gradle.kts", mapping)
    render_template(and_tpl / "app" / "proguard-rules.pro.tmpl", out_dir / "app" / "proguard-rules.pro", mapping)
    render_template(
        and_tpl / "app" / "src" / "main" / "AndroidManifest.xml.tmpl",
        out_dir / "app" / "src" / "main" / "AndroidManifest.xml",
        mapping,
    )
    ET.parse(out_dir / "app" / "src" / "main" / "AndroidManifest.xml")

    res_src = and_tpl / "app" / "src" / "main" / "res"
    res_dst = out_dir / "app" / "src" / "main" / "res"
    shutil.copytree(res_src, res_dst, dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.tmpl"))
    render_template(res_src / "values" / "strings.xml.tmpl", res_dst / "values" / "strings.xml", mapping)
    generate_android_localizations(cfg, res_dst)
    generate_android_icons(res_dst, icon_path)

    kt_dst = out_dir / "app" / "src" / "main" / "java" / pkg_rel
    kt_dst.mkdir(parents=True, exist_ok=True)
    excluded_kt = {"MainActivity.kt.tmpl", "NexusBridgeInterface.kt.tmpl"}
    for tmpl in sorted((and_tpl / "src_kt").glob("*.kt.tmpl")):
        if tmpl.name not in excluded_kt:
            render_template(tmpl, kt_dst / tmpl.name[:-5], mapping)
    for tmpl in sorted((and_nat / "src_kt").glob("*.kt.tmpl")):
        render_template(tmpl, kt_dst / tmpl.name[:-5], mapping)

    cpp_dst = out_dir / "app" / "src" / "main" / "cpp"
    cpp_dst.mkdir(parents=True, exist_ok=True)
    shutil.copy2(and_nat / "cpp" / "CMakeLists.txt", cpp_dst / "CMakeLists.txt")
    render_template(and_nat / "cpp" / "nexus_android_host.cpp", cpp_dst / "nexus_android_host.cpp", mapping)
    shutil.copy2(NATIVE_TEMPLATES_DIR / "common" / "nexus_mobile_ffi.h", cpp_dst / "nexus_mobile_ffi.h")
    compile_xu_phone_object(xu_app, "android-arm64", cpp_dst / "native")

    write_mobile_runtime_config(out_dir / "app" / "src" / "main" / "assets" / "www", cfg, app_id)

    android_home = find_android_home()
    if android_home:
        (out_dir / "local.properties").write_text(f"sdk.dir={android_home}\n", encoding="utf-8")

    result: dict[str, object] = {
        "platform": "android",
        "mode": "native",
        "project_dir": str(out_dir),
        "application_id": app_id,
    }
    if do_build:
        gradle_bin = find_gradle()
        if not gradle_bin:
            raise SystemExit("gradle binary not found")
        if not android_home:
            raise SystemExit("ANDROID_HOME / Android SDK not found")
        env = os.environ.copy()
        env["ANDROID_HOME"] = android_home
        env["ANDROID_SDK_ROOT"] = android_home
        java_home = find_java_home()
        if java_home:
            env["JAVA_HOME"] = java_home
            env["PATH"] = f"{java_home}/bin:{env.get('PATH', '')}"
        subprocess.run([gradle_bin, "--no-daemon", "assembleDebug"], cwd=str(out_dir), env=env, check=True)
        result["apk_path"] = str(out_dir / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk")
    return result
SHARED_BRIDGE_JS = TEMPLATES_DIR / "shared" / "nexus_native_bridge.js"

# Canonical locale -> native folder & StoreKit metadata mapping
IOS_LPROJ_MAP: dict[str, str] = {
    "en": "en",
    "zh-CN": "zh-Hans",
    "zh-TW": "zh-Hant",
    "ja": "ja",
    "ko": "ko",
    "de": "de",
    "fr": "fr",
    "es": "es",
}
ANDROID_VALUES_MAP: dict[str, str] = {
    "en": "values",
    "zh-CN": "values-zh-rCN",
    "zh-TW": "values-zh-rTW",
    "ja": "values-ja",
    "ko": "values-ko",
    "de": "values-de",
    "fr": "values-fr",
    "es": "values-es",
}
STOREKIT_LOCALE_MAP: dict[str, str] = {
    "en": "en_US",
    "zh-CN": "zh_CN",
    "zh-TW": "zh_TW",
    "ja": "ja",
    "ko": "ko",
    "de": "de",
    "fr": "fr_FR",
    "es": "es_ES",
}
PHOTO_PERMISSION_COPY: dict[str, str] = {
    "en": "Save rendered 3D collectible snapshots to your Photos library.",
    "zh-CN": "将 3D 机械藏品留影保存到您的相册。",
    "zh-TW": "將 3D 機械藏品留影儲存到您的相簿。",
    "ja": "3Dコレクションのスナップショットを写真ライブラリに保存します。",
    "ko": "3D 수집품 스냅샷을 사진 보관함에 저장합니다.",
    "de": "Speichern Sie gerenderte 3D-Sammlerstücke in Ihrer Fotomediathek.",
    "fr": "Enregistrez vos clichés 3D dans votre photothèque.",
    "es": "Guarda tus capturas 3D en tu fototeca.",
}
UNLOCK_DISPLAY_NAMES: dict[str, str] = {
    "en": "{app} Full Unlock",
    "zh-CN": "{app} 完整版解锁",
    "zh-TW": "{app} 完整版解鎖",
    "ja": "{app} 完全版",
    "ko": "{app} 전체 버전",
    "de": "{app} Vollversion",
    "fr": "{app} Version complète",
    "es": "{app} Versión completa",
}
UNLOCK_DESCRIPTIONS: dict[str, str] = {
    "en": "Unlock all models and stages permanently with no ads.",
    "zh-CN": "一次买断，永久解锁全部模型与关卡，无广告。",
    "zh-TW": "一次買斷，永久解鎖全部模型與關卡，無廣告。",
    "ja": "全モデルと全ステージを買い切りで永久解放（広告なし）。",
    "ko": "광고 없이 모든 모델과 스테이지를 영구 잠금 해제합니다.",
    "de": "Alle Modelle und Stufen dauerhaft ohne Werbung freischalten.",
    "fr": "Débloquez tous les modèles et niveaux à vie, sans publicité.",
    "es": "Desbloquea todos los modelos y niveles para siempre y sin anuncios.",
}


def find_project_cli() -> Path:
    cli = ROOT / "build" / "nexus-project"
    if cli.is_file():
        return cli
    raise SystemExit(
        f"nexus-project CLI not found at {cli}; run `make project-cli` in {ROOT} first"
    )


def find_gradle() -> str | None:
    on_path = shutil.which("gradle")
    if on_path:
        return on_path
    wrapper_root = Path.home() / ".gradle" / "wrapper" / "dists"
    if wrapper_root.is_dir():
        matches = sorted(wrapper_root.glob("gradle-8.11*/**/bin/gradle"))
        if not matches:
            matches = sorted(wrapper_root.glob("gradle-*/**/bin/gradle"))
        if matches:
            return str(matches[-1])
    return None


def find_java_home() -> str | None:
    env_jh = os.environ.get("JAVA_HOME")
    if env_jh and (Path(env_jh) / "bin" / "java").is_file():
        return env_jh
    for cand in (
        "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home",
        "/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home",
    ):
        if (Path(cand) / "bin" / "java").is_file():
            return cand
    return None


def find_android_home() -> str | None:
    for key in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        val = os.environ.get(key)
        if val and Path(val).is_dir():
            return val
    default_mac = Path.home() / "Library" / "Android" / "sdk"
    if default_mac.is_dir():
        return str(default_mac)
    default_linux = Path.home() / "Android" / "Sdk"
    if default_linux.is_dir():
        return str(default_linux)
    return None


def sanitize_target_name(raw_name: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9]", "", raw_name or "")
    if not cleaned:
        return "NexusApp"
    if cleaned[0].isdigit():
        return "App" + cleaned
    return cleaned


def xml_escape(raw: str) -> str:
    return (
        str(raw)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def strings_escape(raw: str) -> str:
    return str(raw).replace("\\", "\\\\").replace('"', '\\"')


def render_template(src: Path, dst: Path, mapping: dict[str, str]) -> None:
    text = src.read_text(encoding="utf-8")
    for key, val in mapping.items():
        text = text.replace(key, val)
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(text, encoding="utf-8")


def supported_locales_for(cfg: dict) -> list[str]:
    raw = cfg.get("supported_locales") or ["en"]
    out: list[str] = []
    for item in raw:
        s = str(item).strip()
        if s and s not in out:
            out.append(s)
    return out or ["en"]


def localized_app_name(cfg: dict, loc: str) -> str:
    names = cfg.get("localized_app_names")
    if isinstance(names, dict) and names.get(loc):
        return str(names[loc])
    return str(cfg.get("app_name", "NexusApp"))


def generate_runtime_config(cfg: dict) -> dict:
    mon = "free_trial_unlock" if int(cfg.get("monetization_mode", 0)) == 1 else "paid"
    return {
        "protocol": "NXMB1",
        "appName": str(cfg.get("app_name", "NexusApp")),
        "iosBundleId": str(cfg.get("ios_bundle_id", "")),
        "androidApplicationId": str(cfg.get("android_application_id", "")),
        "monetizationMode": mon,
        "unlockProductId": str(cfg.get("unlock_product_id", "")),
        "trialContentLimit": int(cfg.get("trial_content_limit", 0)),
        "restorePurchasesEnabled": bool(cfg.get("restore_purchases_enabled", True)),
        "adFree": bool(cfg.get("ad_free", True)),
        "supportsIpad": bool(cfg.get("supports_ipad", True)),
        "phoneMaxRenderPixels": int(cfg.get("phone_max_render_pixels", 1382400)),
        "tabletMaxRenderPixels": int(cfg.get("tablet_max_render_pixels", 4194304)),
        "enableGyroParallax": bool(cfg.get("enable_gyro_parallax", True)),
        "defaultLocale": str(cfg.get("default_locale", "en")),
        "supportedLocales": supported_locales_for(cfg),
        "achievements": list(cfg.get("achievements", [])),
        "leaderboards": list(cfg.get("leaderboards", [])),
    }


def generate_ios_info_plist(cfg: dict, *, has_launch_color: bool = False) -> str:
    app_name = xml_escape(cfg.get("app_name", "NexusApp"))
    bundle_id = xml_escape(cfg.get("ios_bundle_id", ""))
    version = xml_escape(cfg.get("app_version", "1.0.0"))
    build_num = str(int(cfg.get("build_number", 1)))
    min_os = xml_escape(cfg.get("ios_min_os", "15.0"))
    supports_ipad = bool(cfg.get("supports_ipad", True))
    req_fs = "<true/>" if bool(cfg.get("requires_full_screen", True)) else "<false/>"
    locales = supported_locales_for(cfg)
    ios_locs = [IOS_LPROJ_MAP.get(loc, loc) for loc in locales]
    dev_region = IOS_LPROJ_MAP.get(str(cfg.get("default_locale", "en")), "en")

    def _arr(items: list[str]) -> str:
        body = "\n".join(f"    <string>{xml_escape(it)}</string>" for it in items)
        return f"  <array>\n{body}\n  </array>"

    iphone_ors = _arr(list(cfg.get("iphone_orientations", ["UIInterfaceOrientationPortrait"])))
    loc_arr = _arr(ios_locs)
    ipad_block = ""
    family_ipad = ""
    if supports_ipad:
        family_ipad = "    <integer>2</integer>\n"
        ipad_ors = _arr(
            list(
                cfg.get(
                    "ipad_orientations",
                    [
                        "UIInterfaceOrientationPortrait",
                        "UIInterfaceOrientationPortraitUpsideDown",
                        "UIInterfaceOrientationLandscapeLeft",
                        "UIInterfaceOrientationLandscapeRight",
                    ],
                )
            )
        )
        ipad_block = f"  <key>UISupportedInterfaceOrientations~ipad</key>\n{ipad_ors}\n"

    launch_color_name = "LaunchBg" if has_launch_color else ""
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
        '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0">\n<dict>\n'
        "  <key>CFBundleDevelopmentRegion</key>\n"
        f"  <string>{xml_escape(dev_region)}</string>\n"
        "  <key>CFBundleLocalizations</key>\n"
        f"{loc_arr}\n"
        "  <key>CFBundleDisplayName</key>\n"
        f"  <string>{app_name}</string>\n"
        "  <key>CFBundleName</key>\n"
        f"  <string>{app_name}</string>\n"
        "  <key>CFBundleExecutable</key>\n"
        "  <string>$(EXECUTABLE_NAME)</string>\n"
        "  <key>CFBundleIdentifier</key>\n"
        f"  <string>{bundle_id}</string>\n"
        "  <key>CFBundleShortVersionString</key>\n"
        f"  <string>{version}</string>\n"
        "  <key>CFBundleVersion</key>\n"
        f"  <string>{build_num}</string>\n"
        "  <key>CFBundleInfoDictionaryVersion</key>\n"
        "  <string>6.0</string>\n"
        "  <key>CFBundlePackageType</key>\n"
        "  <string>APPL</string>\n"
        "  <key>LSRequiresIPhoneOS</key>\n"
        "  <true/>\n"
        "  <key>MinimumOSVersion</key>\n"
        f"  <string>{min_os}</string>\n"
        "  <key>UILaunchScreen</key>\n"
        "  <dict>\n"
        "    <key>UIColorName</key>\n"
        f"    <string>{launch_color_name}</string>\n"
        "  </dict>\n"
        "  <key>UIApplicationSceneManifest</key>\n"
        "  <dict>\n"
        "    <key>UIApplicationSupportsMultipleScenes</key>\n"
        "    <false/>\n"
        "    <key>UISceneConfigurations</key>\n"
        "    <dict>\n"
        "      <key>UIWindowSceneSessionRoleApplication</key>\n"
        "      <array>\n"
        "        <dict>\n"
        "          <key>UISceneConfigurationName</key>\n"
        "          <string>Default Configuration</string>\n"
        "          <key>UISceneDelegateClassName</key>\n"
        "          <string>$(PRODUCT_MODULE_NAME).SceneDelegate</string>\n"
        "        </dict>\n"
        "      </array>\n"
        "    </dict>\n"
        "  </dict>\n"
        "  <key>UIDeviceFamily</key>\n"
        "  <array>\n"
        "    <integer>1</integer>\n"
        f"{family_ipad}"
        "  </array>\n"
        "  <key>UIRequiresFullScreen</key>\n"
        f"  {req_fs}\n"
        "  <key>UIStatusBarHidden</key>\n"
        "  <true/>\n"
        "  <key>UISupportedInterfaceOrientations</key>\n"
        f"{iphone_ors}\n"
        f"{ipad_block}"
        "  <key>ITSAppUsesNonExemptEncryption</key>\n"
        "  <false/>\n"
        "  <key>NSPhotoLibraryAddUsageDescription</key>\n"
        f"  <string>{xml_escape(PHOTO_PERMISSION_COPY['en'])}</string>\n"
        "</dict>\n</plist>\n"
    )


def generate_ios_privacy_manifest(cfg: dict) -> str:
    tracking = "<false/>" if bool(cfg.get("no_third_party_tracking", True)) else "<true/>"
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
        '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        '<plist version="1.0">\n<dict>\n'
        "  <key>NSPrivacyTracking</key>\n"
        f"  {tracking}\n"
        "  <key>NSPrivacyTrackingDomains</key>\n  <array/>\n"
        "  <key>NSPrivacyCollectedDataTypes</key>\n  <array/>\n"
        "  <key>NSPrivacyAccessedAPITypes</key>\n"
        "  <array>\n"
        "    <dict>\n"
        "      <key>NSPrivacyAccessedAPIType</key>\n"
        "      <string>NSPrivacyAccessedAPICategoryUserDefaults</string>\n"
        "      <key>NSPrivacyAccessedAPITypeReasons</key>\n"
        "      <array>\n"
        "        <string>CA92.1</string>\n"
        "      </array>\n"
        "    </dict>\n"
        "  </array>\n"
        "</dict>\n</plist>\n"
    )


def generate_ios_entitlements_plist(cfg: dict) -> str:
    entries: list[str] = []
    if bool(cfg.get("enable_game_center", True)):
        entries.append("  <key>com.apple.developer.game-center</key>\n  <true/>")
    if bool(cfg.get("enable_icloud_save", True)):
        entries.append(
            "  <key>com.apple.developer.ubiquity-kvstore-identifier</key>\n"
            "  <string>$(TeamIdentifierPrefix)$(CFBundleIdentifier)</string>"
        )
    body = "\n".join(entries)
    if body:
        body += "\n"
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" '
        '"http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n'
        f'<plist version="1.0">\n<dict>\n{body}</dict>\n</plist>\n'
    )


def generate_storekit_config(cfg: dict) -> str:
    app_name = str(cfg.get("app_name", "NexusApp"))
    product_id = str(cfg.get("unlock_product_id", ""))
    locs: list[dict] = []
    for loc in supported_locales_for(cfg):
        sk_loc = STOREKIT_LOCALE_MAP.get(loc, "en_US")
        locs.append(
            {
                "description": UNLOCK_DESCRIPTIONS.get(loc, UNLOCK_DESCRIPTIONS["en"]),
                "displayName": UNLOCK_DISPLAY_NAMES.get(loc, UNLOCK_DISPLAY_NAMES["en"]).format(app=app_name),
                "locale": sk_loc,
            }
        )
    doc = {
        "identifier": "A1B2C3D4",
        "nonRenewingSubscriptions": [],
        "products": [
            {
                "displayPrice": "2.99",
                "familyShareable": True,
                "internalID": "FULL_UNLOCK_001",
                "localizations": locs,
                "productID": product_id,
                "referenceName": "Full Unlock",
                "type": "NonConsumable",
            }
        ],
        "settings": {
            "_failTransactionsEnabled": False,
            "_storeKitErrors": [],
        },
        "subscriptionGroups": [],
        "version": {"major": 3, "minor": 0},
    }
    return json.dumps(doc, indent=2, ensure_ascii=False) + "\n"


def generate_ios_localizations(cfg: dict, resources_dir: Path) -> None:
    resources_dir.mkdir(parents=True, exist_ok=True)
    for loc in supported_locales_for(cfg):
        lproj_name = IOS_LPROJ_MAP.get(loc, loc)
        lproj_dir = resources_dir / f"{lproj_name}.lproj"
        lproj_dir.mkdir(parents=True, exist_ok=True)
        disp = strings_escape(localized_app_name(cfg, loc))
        photo_desc = strings_escape(PHOTO_PERMISSION_COPY.get(loc, PHOTO_PERMISSION_COPY["en"]))
        (lproj_dir / "InfoPlist.strings").write_text(
            f'"CFBundleDisplayName" = "{disp}";\n'
            f'"NSPhotoLibraryAddUsageDescription" = "{photo_desc}";\n',
            encoding="utf-8",
        )


def generate_ios_assets(assets_dst: Path, icon_path: Path | None) -> bool:
    """Copy Assets.xcassets, install opaque 1024x1024 icon and dark LaunchBg color set."""
    if not (assets_dst / "Contents.json").is_file():
        (assets_dst / "Contents.json").write_text(
            '{\n  "info": { "author": "xcode", "version": 1 }\n}\n',
            encoding="utf-8",
        )
    # Dark LaunchScreen colorset matching #070D19
    launch_dir = assets_dst / "LaunchBg.colorset"
    launch_dir.mkdir(parents=True, exist_ok=True)
    (launch_dir / "Contents.json").write_text(
        json.dumps(
            {
                "colors": [
                    {
                        "color": {
                            "color-space": "srgb",
                            "components": {"alpha": "1.000", "blue": "0.098", "green": "0.051", "red": "0.027"},
                        },
                        "idiom": "universal",
                    }
                ],
                "info": {"author": "xcode", "version": 1},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    if icon_path and icon_path.is_file():
        from PIL import Image

        iconset = assets_dst / "AppIcon.appiconset"
        iconset.mkdir(parents=True, exist_ok=True)
        with Image.open(icon_path) as im:
            rgb = im.convert("RGB")
            if rgb.size != (1024, 1024):
                rgb = rgb.resize((1024, 1024), Image.Resampling.LANCZOS)
            rgb.save(iconset / "AppIcon-1024.png", format="PNG", optimize=True)
        (iconset / "Contents.json").write_text(
            json.dumps(
                {
                    "images": [
                        {
                            "filename": "AppIcon-1024.png",
                            "idiom": "universal",
                            "platform": "ios",
                            "size": "1024x1024",
                        }
                    ],
                    "info": {"author": "xcode", "version": 1},
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
    return True


def generate_android_icons(res_dst: Path, icon_path: Path | None) -> None:
    if not (icon_path and icon_path.is_file()):
        return
    from PIL import Image

    with Image.open(icon_path) as im:
        rgb = im.convert("RGB")
        # Legacy launcher PNGs for all densities
        for qual, size in (
            ("mipmap-mdpi", 48),
            ("mipmap-hdpi", 72),
            ("mipmap-xhdpi", 96),
            ("mipmap-xxhdpi", 144),
            ("mipmap-xxxhdpi", 192),
        ):
            out_dir = res_dst / qual
            out_dir.mkdir(parents=True, exist_ok=True)
            resized = rgb.resize((size, size), Image.Resampling.LANCZOS)
            resized.save(out_dir / "ic_launcher.png", format="PNG", optimize=True)

        # Adaptive icon foreground (432x432 with icon artwork scaled into 66% safe zone)
        fg_canvas = Image.new("RGBA", (432, 432), (11, 20, 36, 255))
        fg_art = rgb.resize((336, 336), Image.Resampling.LANCZOS)
        fg_canvas.paste(fg_art, (48, 48))
        nodpi_dir = res_dst / "drawable-nodpi"
        nodpi_dir.mkdir(parents=True, exist_ok=True)
        fg_canvas.save(nodpi_dir / "ic_launcher_foreground.png", format="PNG", optimize=True)

    # Remove vector placeholder so aapt2 does not see duplicate ic_launcher_foreground resources
    vec_placeholder = res_dst / "drawable" / "ic_launcher_foreground.xml"
    if vec_placeholder.is_file():
        vec_placeholder.unlink()


def generate_android_localizations(cfg: dict, res_dst: Path) -> None:
    locales = supported_locales_for(cfg)
    xml_dir = res_dst / "xml"
    xml_dir.mkdir(parents=True, exist_ok=True)
    locale_items = "\n".join(f'    <locale android:name="{xml_escape(loc)}" />' for loc in locales)
    (xml_dir / "locales_config.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<locale-config xmlns:android="http://schemas.android.com/apk/res/android">\n'
        f"{locale_items}\n"
        "</locale-config>\n",
        encoding="utf-8",
    )
    play_games_id = str(cfg.get("play_games_app_id", "") or "").strip() or "0"
    for loc in locales:
        if loc == "en":
            continue
        qual = ANDROID_VALUES_MAP.get(loc)
        if not qual:
            continue
        val_dir = res_dst / qual
        val_dir.mkdir(parents=True, exist_ok=True)
        app_name = xml_escape(localized_app_name(cfg, loc))
        (val_dir / "strings.xml").write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<resources>\n"
            f'    <string name="app_name">{app_name}</string>\n'
            f'    <string name="game_services_project_id">{xml_escape(play_games_id)}</string>\n'
            "</resources>\n",
            encoding="utf-8",
        )


def stage_web_bundle(web_dir: Path, dst_www: Path, cfg: dict, app_id: str) -> None:
    if dst_www.exists():
        shutil.rmtree(dst_www)
    shutil.copytree(web_dir, dst_www)

    # Inject shared NXMB1 native bridge adapter right before mobile_app_runtime.js.
    runtime_dir = dst_www / "runtime"
    runtime_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(SHARED_BRIDGE_JS, runtime_dir / "nexus_native_bridge.js")

    index_path = dst_www / "index.html"
    if index_path.is_file():
        html = index_path.read_text(encoding="utf-8")
        if "nexus_native_bridge.js" not in html:
            tag = '  <script src="./runtime/nexus_native_bridge.js"></script>\n'
            pat = re.compile(r'([ \t]*<script\s+src="[^"]*mobile_app_runtime\.js[^"]*"></script>\s*)')
            if pat.search(html):
                html = pat.sub(tag + r"\1", html, count=1)
            elif "</head>" in html:
                html = html.replace("</head>", tag + "</head>", 1)
            else:
                html = tag + html
            index_path.write_text(html, encoding="utf-8")

    # Replace preview MOBILE_APP_ID with the store bundle/application ID.
    ad_cfg = dst_www / "host" / "ad_config.js"
    if ad_cfg.is_file():
        src = ad_cfg.read_text(encoding="utf-8")
        src = src.replace('"__mobile_preview__"', json.dumps(app_id))
        src = re.sub(
            r'MOBILE_APP_ID\s*:\s*"[^"]*"',
            f'MOBILE_APP_ID: {json.dumps(app_id)}',
            src,
        )
        ad_cfg.write_text(src, encoding="utf-8")

    # Emit normalized NXMB1 runtime config read by Swift & Kotlin shells.
    rt_cfg = generate_runtime_config(cfg)
    (dst_www / "mobile_runtime_config.json").write_text(
        json.dumps(rt_cfg, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def build_ios_project(
    cfg: dict,
    web_dir: Path,
    out_dir: Path,
    *,
    do_build: bool = False,
    icon_path: Path | None = None,
    ios_team_id: str | None = None,
    ios_free_signing: bool = False,
) -> dict:
    ios_tpl = TEMPLATES_DIR / "ios"
    target_name = sanitize_target_name(cfg.get("app_name", "NexusApp"))
    bundle_id = str(cfg["ios_bundle_id"])
    bundle_prefix = bundle_id.rsplit(".", 1)[0] if "." in bundle_id else bundle_id
    team_id = str((ios_team_id if ios_team_id is not None else cfg.get("ios_team_id", "")) or "").strip()
    team_lines: list[str] = []
    if team_id:
        team_lines.append(f'        DEVELOPMENT_TEAM: "{team_id}"')
        team_lines.append('        CODE_SIGN_STYLE: "Automatic"')
    team_line = "\n".join(team_lines)
    device_family = "1,2" if bool(cfg.get("supports_ipad", True)) else "1"

    mapping = {
        "__APP_NAME__": target_name,
        "__BUNDLE_PREFIX__": bundle_prefix,
        "__IOS_BUNDLE_ID__": bundle_id,
        "__IOS_MIN_OS__": str(cfg.get("ios_min_os", "15.0")),
        "__APP_VERSION__": str(cfg.get("app_version", "1.0.0")),
        "__BUILD_NUMBER__": str(int(cfg.get("build_number", 1))),
        "__DEVICE_FAMILY__": device_family,
        "__TEAM_ID_LINE__": team_line,
        "__UNLOCK_PRODUCT_ID__": str(cfg.get("unlock_product_id", "")),
    }

    _safe_clean_out_dir(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    render_template(ios_tpl / "project.yml.tmpl", out_dir / "project.yml", mapping)
    sk_dir = out_dir / "StoreKit"
    sk_dir.mkdir(parents=True, exist_ok=True)
    (sk_dir / "Products.storekit").write_text(generate_storekit_config(cfg), encoding="utf-8")

    src_out = out_dir / "Sources"
    src_out.mkdir(parents=True, exist_ok=True)
    for swift_file in sorted((ios_tpl / "Sources").glob("*.swift")):
        shutil.copy2(swift_file, src_out / swift_file.name)

    app_dir = out_dir / "App"
    app_dir.mkdir(parents=True, exist_ok=True)
    assets_dst = app_dir / "Assets.xcassets"
    shutil.copytree(ios_tpl / "App" / "Assets.xcassets", assets_dst, dirs_exist_ok=True)
    has_launch_color = generate_ios_assets(assets_dst, icon_path)
    generate_ios_localizations(cfg, app_dir / "Resources")

    (app_dir / "Info.plist").write_text(generate_ios_info_plist(cfg, has_launch_color=has_launch_color), encoding="utf-8")
    (app_dir / "PrivacyInfo.xcprivacy").write_text(generate_ios_privacy_manifest(cfg), encoding="utf-8")
    ent_cfg = dict(cfg)
    if ios_free_signing:
        ent_cfg["enable_icloud_save"] = False
        ent_cfg["enable_game_center"] = False
    (app_dir / f"{target_name}.entitlements").write_text(generate_ios_entitlements_plist(ent_cfg), encoding="utf-8")

    # Sanity-parse generated plists via ElementTree to guarantee valid XML.
    for plist_name in ("Info.plist", "PrivacyInfo.xcprivacy", f"{target_name}.entitlements"):
        ET.parse(app_dir / plist_name)

    stage_web_bundle(web_dir, app_dir / "www", cfg, bundle_id)

    result: dict[str, object] = {
        "platform": "ios",
        "project_dir": str(out_dir),
        "target_name": target_name,
        "bundle_id": bundle_id,
    }

    xcodegen = shutil.which("xcodegen")
    if xcodegen:
        subprocess.run([xcodegen, "generate"], cwd=str(out_dir), check=True)
        result["xcodeproj"] = str(out_dir / f"{target_name}.xcodeproj")

    if do_build:
        if not xcodegen:
            raise SystemExit("xcodegen is required for iOS --build")
        derived = out_dir / ".derived"
        subprocess.run(
            [
                "xcodebuild",
                "-project",
                f"{target_name}.xcodeproj",
                "-scheme",
                target_name,
                "-sdk",
                "iphonesimulator",
                "-destination",
                "generic/platform=iOS Simulator",
                "-configuration",
                "Debug",
                "-derivedDataPath",
                str(derived),
                "CODE_SIGNING_ALLOWED=NO",
                "build",
            ],
            cwd=str(out_dir),
            check=True,
        )
        app_bundle = derived / "Build" / "Products" / "Debug-iphonesimulator" / f"{target_name}.app"
        result["app_bundle"] = str(app_bundle)

    return result


def build_android_project(
    cfg: dict,
    web_dir: Path,
    out_dir: Path,
    *,
    do_build: bool = False,
    icon_path: Path | None = None,
) -> dict:
    and_tpl = TEMPLATES_DIR / "android"
    app_name = sanitize_target_name(cfg.get("app_name", "NexusApp"))
    app_id = str(cfg["android_application_id"])
    pkg_rel = Path(*app_id.split("."))
    is_trial = int(cfg.get("monetization_mode", 0)) == 1
    billing_perm = '    <uses-permission android:name="com.android.vending.BILLING" />\n' if is_trial else ""
    gyro_feat = (
        '    <uses-feature android:name="android.hardware.sensor.gyroscope" android:required="false" />\n'
        if bool(cfg.get("enable_gyro_parallax", True))
        else ""
    )
    supports_tablet = "true" if bool(cfg.get("android_supports_tablet", True)) else "false"
    play_games_id = str(cfg.get("play_games_app_id", "") or "").strip() or "0"

    mapping = {
        "__APP_NAME__": app_name,
        "__ANDROID_APP_ID__": app_id,
        "__ANDROID_MIN_SDK__": str(int(cfg.get("android_min_sdk", 26))),
        "__ANDROID_TARGET_SDK__": str(int(cfg.get("android_target_sdk", 35))),
        "__APP_VERSION__": str(cfg.get("app_version", "1.0.0")),
        "__BUILD_NUMBER__": str(int(cfg.get("build_number", 1))),
        "__BILLING_PERMISSION__": billing_perm,
        "__GYRO_FEATURE__": gyro_feat,
        "__NATIVE_CONFIG_CHANGES__": "",
        "__SUPPORTS_TABLET__": supports_tablet,
        "__PLAY_GAMES_APP_ID__": play_games_id,
    }

    _safe_clean_out_dir(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    render_template(and_tpl / "settings.gradle.kts.tmpl", out_dir / "settings.gradle.kts", mapping)
    render_template(and_tpl / "build.gradle.kts.tmpl", out_dir / "build.gradle.kts", mapping)
    render_template(and_tpl / "gradle.properties.tmpl", out_dir / "gradle.properties", mapping)
    render_template(
        and_tpl / "gradle" / "wrapper" / "gradle-wrapper.properties.tmpl",
        out_dir / "gradle" / "wrapper" / "gradle-wrapper.properties",
        mapping,
    )
    render_template(and_tpl / "app" / "build.gradle.kts.tmpl", out_dir / "app" / "build.gradle.kts", mapping)
    render_template(and_tpl / "app" / "proguard-rules.pro.tmpl", out_dir / "app" / "proguard-rules.pro", mapping)
    render_template(
        and_tpl / "app" / "src" / "main" / "AndroidManifest.xml.tmpl",
        out_dir / "app" / "src" / "main" / "AndroidManifest.xml",
        mapping,
    )
    ET.parse(out_dir / "app" / "src" / "main" / "AndroidManifest.xml")

    res_src = and_tpl / "app" / "src" / "main" / "res"
    res_dst = out_dir / "app" / "src" / "main" / "res"
    shutil.copytree(res_src, res_dst, dirs_exist_ok=True, ignore=shutil.ignore_patterns("*.tmpl"))
    render_template(res_src / "values" / "strings.xml.tmpl", res_dst / "values" / "strings.xml", mapping)
    generate_android_localizations(cfg, res_dst)
    generate_android_icons(res_dst, icon_path)

    kt_dst = out_dir / "app" / "src" / "main" / "java" / pkg_rel
    kt_dst.mkdir(parents=True, exist_ok=True)
    for tmpl in sorted((and_tpl / "src_kt").glob("*.kt.tmpl")):
        render_template(tmpl, kt_dst / tmpl.name[:-5], mapping)

    stage_web_bundle(web_dir, out_dir / "app" / "src" / "main" / "assets" / "www", cfg, app_id)

    android_home = find_android_home()
    if android_home:
        (out_dir / "local.properties").write_text(f"sdk.dir={android_home}\n", encoding="utf-8")

    result: dict[str, object] = {
        "platform": "android",
        "project_dir": str(out_dir),
        "application_id": app_id,
    }

    if do_build:
        gradle_bin = find_gradle()
        if not gradle_bin:
            raise SystemExit("gradle binary not found (checked PATH and ~/.gradle/wrapper/dists)")
        if not android_home:
            raise SystemExit("ANDROID_HOME / Android SDK not found")
        env = os.environ.copy()
        env["ANDROID_HOME"] = android_home
        env["ANDROID_SDK_ROOT"] = android_home
        java_home = find_java_home()
        if java_home:
            env["JAVA_HOME"] = java_home
            env["PATH"] = f"{java_home}/bin:{env.get('PATH', '')}"
        subprocess.run([gradle_bin, "--no-daemon", "assembleDebug"], cwd=str(out_dir), env=env, check=True)
        apk_path = out_dir / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk"
        result["apk_path"] = str(apk_path)

    return result


def build_mobile_apps(
    store_config: Path,
    web_dir: Path | None,
    output_dir: Path,
    *,
    mode: str = "webview",
    xu_app: Path | None = None,
    platform: str = "both",
    do_build: bool = False,
    skip_cli_validate: bool = False,
    icon_path: Path | None = None,
    ios_team_id: str | None = None,
    ios_free_signing: bool = False,
    ios_sim: bool = False,
) -> list[dict]:
    store_config = store_config.resolve()
    output_dir = output_dir.resolve()
    if not store_config.is_file():
        raise SystemExit(f"store config not found: {store_config}")
    if mode == "native":
        if xu_app is None or not xu_app.resolve().exists():
            raise SystemExit(f"--xu-app path required for --mode native: {xu_app}")
        xu_app = xu_app.resolve()
    else:
        if web_dir is None or not web_dir.resolve().is_dir():
            raise SystemExit(f"web directory not found: {web_dir}")
        web_dir = web_dir.resolve()

    if icon_path is None:
        auto_icon = store_config.parent / "assets" / "mobile_store" / "app_icon_1024.png"
        if auto_icon.is_file():
            icon_path = auto_icon

    if not skip_cli_validate:
        cli = find_project_cli()
        subprocess.run([str(cli), "mobile-validate", str(store_config)], check=True)

    cfg = json.loads(store_config.read_text(encoding="utf-8"))
    output_dir.mkdir(parents=True, exist_ok=True)
    results: list[dict] = []

    if platform in ("ios", "both"):
        ios_out = output_dir / "ios-app" if platform == "both" else output_dir
        if mode == "native":
            assert xu_app is not None
            results.append(
                build_ios_native_project(
                    cfg, xu_app, ios_out, do_build=do_build, icon_path=icon_path,
                    ios_team_id=ios_team_id, ios_free_signing=ios_free_signing, ios_sim=ios_sim,
                )
            )
        else:
            assert web_dir is not None
            results.append(
                build_ios_project(
                    cfg, web_dir, ios_out, do_build=do_build, icon_path=icon_path,
                    ios_team_id=ios_team_id, ios_free_signing=ios_free_signing,
                )
            )
    if platform in ("android", "both"):
        and_out = output_dir / "android-app" if platform == "both" else output_dir
        if mode == "native":
            assert xu_app is not None
            results.append(
                build_android_native_project(cfg, xu_app, and_out, do_build=do_build, icon_path=icon_path)
            )
        else:
            assert web_dir is not None
            results.append(build_android_project(cfg, web_dir, and_out, do_build=do_build, icon_path=icon_path))

    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("webview", "native"), default="webview", help="App host architecture")
    parser.add_argument("--xu-app", type=Path, default=None, help="Xu app module directory (required for --mode native)")
    parser.add_argument("--store-config", type=Path, required=True, help="Path to mobile_store.json")
    parser.add_argument("--web-dir", type=Path, default=None, help="Staged WebGL/Wasm mobile preview directory (webview mode)")
    parser.add_argument("--platform", choices=("ios", "android", "both"), default="both")
    parser.add_argument("--output", type=Path, required=True, help="Output directory")
    parser.add_argument("--icon", type=Path, default=None, help="Optional 1024x1024 PNG icon source")
    parser.add_argument("--ios-team-id", default=None, help="Override Apple DEVELOPMENT_TEAM for device signing")
    parser.add_argument(
        "--ios-free-signing",
        action="store_true",
        help="Strip paid-only iCloud/GameCenter entitlements for Apple Personal Team device testing",
    )
    parser.add_argument("--ios-sim", action="store_true", help="Compile native Xu object for iOS Simulator arm64")
    parser.add_argument("--build", action="store_true", help="Run native xcodebuild / Gradle assembleDebug")
    parser.add_argument("--skip-cli-validate", action="store_true", help="Skip nexus-project mobile-validate call")
    args = parser.parse_args()

    results = build_mobile_apps(
        args.store_config,
        args.web_dir,
        args.output,
        mode=args.mode,
        xu_app=args.xu_app,
        platform=args.platform,
        do_build=args.build,
        skip_cli_validate=args.skip_cli_validate,
        icon_path=args.icon,
        ios_team_id=args.ios_team_id,
        ios_free_signing=args.ios_free_signing,
        ios_sim=args.ios_sim,
    )
    print(json.dumps({"ok": True, "targets": results}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
