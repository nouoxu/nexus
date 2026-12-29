#!/usr/bin/env python3
"""Smoke-check Nexus build_mobile_app.py scaffolding for iOS and Android."""
from __future__ import annotations

import json
from pathlib import Path
import sys
import tempfile
import xml.etree.ElementTree as ET
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
import build_mobile_app as bma  # noqa: E402


def main() -> int:
    store_cfg = {
        "format": "nexus.mobile_store",
        "version": 1,
        "app_name": "SampleAtelier",
        "app_version": "1.2.3",
        "build_number": 7,
        "ios_bundle_id": "com.example.sampleatelier",
        "ios_min_os": "15.0",
        "supports_ipad": True,
        "requires_full_screen": True,
        "enable_icloud_save": True,
        "enable_game_center": True,
        "android_application_id": "com.example.sampleatelier",
        "android_min_sdk": 26,
        "android_target_sdk": 35,
        "android_supports_tablet": True,
        "monetization_mode": 1,
        "unlock_product_id": "com.example.sampleatelier.full_unlock",
        "trial_content_limit": 1,
        "restore_purchases_enabled": True,
        "ad_free": True,
        "no_third_party_tracking": True,
        "enable_gyro_parallax": True,
        "default_locale": "en",
        "supported_locales": ["en", "zh-CN", "zh-TW", "ja", "ko", "de", "fr", "es"],
        "achievements": [
            {"logical_id": "FIRST_CLEAR", "ios_id": "ios.ach.first", "android_id": "and_ach_first"}
        ],
        "leaderboards": [],
    }

    with tempfile.TemporaryDirectory(prefix="nexus-mob-bld-") as td:
        base = Path(td)
        cfg_path = base / "mobile_store.json"
        cfg_path.write_text(json.dumps(store_cfg), encoding="utf-8")

        web_dir = base / "web"
        (web_dir / "runtime").mkdir(parents=True)
        (web_dir / "host").mkdir(parents=True)
        (web_dir / "game.wasm").write_bytes(b"\x00asm\x01\x00\x00\x00")
        (web_dir / "runtime" / "mobile_app_runtime.js").write_text("// rt\n", encoding="utf-8")
        (web_dir / "host" / "ad_config.js").write_text(
            'const C = { MOBILE_APP_ID: "__mobile_preview__" };\n',
            encoding="utf-8",
        )
        (web_dir / "index.html").write_text(
            '<!DOCTYPE html><html><head></head><body>'
            '  <script src="./runtime/mobile_app_runtime.js"></script>\n'
            '</body></html>\n',
            encoding="utf-8",
        )

        from PIL import Image

        icon_path = base / "test_icon.png"
        Image.new("RGBA", (1024, 1024), (24, 48, 88, 200)).save(icon_path, format="PNG")

        out_dir = base / "out"
        results = bma.build_mobile_apps(
            cfg_path,
            web_dir,
            out_dir,
            platform="both",
            do_build=False,
            skip_cli_validate=True,
            icon_path=icon_path,
        )
        assert len(results) == 2

        # Verify iOS layout, 8-language .lproj bundles, opaque icon, and dark LaunchBg
        ios_dir = out_dir / "ios-app"
        assert (ios_dir / "project.yml").is_file()
        assert (ios_dir / "StoreKit" / "Products.storekit").is_file()
        assert (ios_dir / "Sources" / "StoreKitManager.swift").is_file()
        assert (ios_dir / "Sources" / "SceneDelegate.swift").is_file()
        assert (ios_dir / "Sources" / "NexusAssetSchemeHandler.swift").is_file()
        assert (ios_dir / "App" / "Assets.xcassets" / "LaunchBg.colorset" / "Contents.json").is_file()
        ios_icon = ios_dir / "App" / "Assets.xcassets" / "AppIcon.appiconset" / "AppIcon-1024.png"
        assert ios_icon.is_file()
        with Image.open(ios_icon) as im:
            assert im.size == (1024, 1024) and im.mode == "RGB", f"iOS icon must be opaque 1024x1024 RGB, got {im.size} {im.mode}"
        for lproj in ("en", "zh-Hans", "zh-Hant", "ja", "ko", "de", "fr", "es"):
            assert (ios_dir / "App" / "Resources" / f"{lproj}.lproj" / "InfoPlist.strings").is_file(), f"missing {lproj}.lproj"
        assert (ios_dir / "App" / "www" / "game.wasm").is_file()
        assert (ios_dir / "App" / "www" / "runtime" / "nexus_native_bridge.js").is_file()
        ios_html = (ios_dir / "App" / "www" / "index.html").read_text(encoding="utf-8")
        assert ios_html.index("nexus_native_bridge.js") < ios_html.index("mobile_app_runtime.js")
        ios_ad_cfg = (ios_dir / "App" / "www" / "host" / "ad_config.js").read_text(encoding="utf-8")
        assert "com.example.sampleatelier" in ios_ad_cfg and "__mobile_preview__" not in ios_ad_cfg
        for p in ("Info.plist", "PrivacyInfo.xcprivacy", "SampleAtelier.entitlements"):
            ET.parse(ios_dir / "App" / p)
        info_txt = (ios_dir / "App" / "Info.plist").read_text(encoding="utf-8")
        assert "<integer>2</integer>" in info_txt and "UISupportedInterfaceOrientations~ipad" in info_txt
        assert "CFBundleLocalizations" in info_txt and "LaunchBg" in info_txt
        assert "UIApplicationSceneManifest" in info_txt and "SceneDelegate" in info_txt

        # Verify Android layout, 8-language values-*, adaptive icon, and locales_config
        and_dir = out_dir / "android-app"
        assert (and_dir / "settings.gradle.kts").is_file()
        assert (and_dir / "app" / "build.gradle.kts").is_file()
        assert (and_dir / "app" / "src" / "main" / "res" / "mipmap-xxxhdpi" / "ic_launcher.png").is_file()
        assert (and_dir / "app" / "src" / "main" / "res" / "drawable-nodpi" / "ic_launcher_foreground.png").is_file()
        assert not (and_dir / "app" / "src" / "main" / "res" / "drawable" / "ic_launcher_foreground.xml").exists()
        assert (and_dir / "app" / "src" / "main" / "res" / "xml" / "locales_config.xml").is_file()
        for qual in ("values-zh-rCN", "values-zh-rTW", "values-ja", "values-ko", "values-de", "values-fr", "values-es"):
            assert (and_dir / "app" / "src" / "main" / "res" / qual / "strings.xml").is_file(), f"missing {qual}"
        pkg_dir = and_dir / "app" / "src" / "main" / "java" / "com" / "example" / "sampleatelier"
        assert (pkg_dir / "MainActivity.kt").is_file()
        assert (pkg_dir / "BillingManager.kt").is_file()
        assert (and_dir / "app" / "src" / "main" / "assets" / "www" / "runtime" / "nexus_native_bridge.js").is_file()
        man_txt = (and_dir / "app" / "src" / "main" / "AndroidManifest.xml").read_text(encoding="utf-8")
        assert "com.android.vending.BILLING" in man_txt
        assert "android.hardware.sensor.gyroscope" in man_txt
        assert "package=" not in man_txt and "<uses-sdk" not in man_txt
        # Only the native Activity handles locale changes in place. The
        # WebView build continues using Android's resource reload behaviour.
        def handled_changes(project: Path) -> set[str]:
            manifest = ET.parse(project / "app" / "src" / "main" / "AndroidManifest.xml")
            activity = manifest.find("./application/activity")
            assert activity is not None
            modes = activity.attrib["{http://schemas.android.com/apk/res/android}configChanges"]
            return set(modes.split("|"))

        native_dir = base / "native-android"
        with patch.object(bma, "compile_xu_phone_object"):
            bma.build_android_native_project(store_cfg, base / "game", native_dir, icon_path=icon_path)
        extra = {"fontScale", "locale", "layoutDirection"}
        web_modes = handled_changes(and_dir)
        assert web_modes.isdisjoint(extra)
        assert handled_changes(native_dir) == web_modes | extra
        main = native_dir / "app" / "src" / "main"
        activity = (main / "java" / "com" / "example" / "sampleatelier" / "MainActivity.kt").read_text()
        bridge = (main / "cpp" / "nexus_android_host.cpp").read_text()
        assert "onConfigurationChanged" in activity and "nativeSetLocale(" in activity
        assert "NX_JNI_FN(void, nativeSetLocale)" in bridge
        assert "if (!isChangingConfigurations) nativeShutdown()" in activity
        assert "updateSafeArea(width, height)" in activity

        gradle_txt = (and_dir / "app" / "build.gradle.kts").read_text(encoding="utf-8")
        assert "useLegacyPackaging = false" in gradle_txt
        and_ad_cfg = (and_dir / "app" / "src" / "main" / "assets" / "www" / "host" / "ad_config.js").read_text(encoding="utf-8")
        assert "com.example.sampleatelier" in and_ad_cfg and "__mobile_preview__" not in and_ad_cfg

    print("PASS: mobile_app_builder_checks (iOS XcodeGen + Android Gradle scaffolding & NXMB1 injection)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
