#!/usr/bin/env bash
set -euo pipefail

mac_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$mac_root/.." && pwd)"

usage() {
    cat <<'EOF'
Usage: bash macos/build-app.sh [--output-dir DIR] [--configuration Debug|Release]
       [--helper FILE] [--sign-identity IDENTITY] [--dmg]

Build an Apple Silicon Mac Catalyst app from the iPad source.
--helper bundles Mihomo and the native system proxy helper for local use.
EOF
}

output=""
configuration=Release
helper=""
sign_identity=-
make_dmg=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --output-dir)
            output="${2:?--output-dir requires a directory}"
            shift 2
            ;;
        --configuration)
            configuration="${2:?--configuration requires Debug or Release}"
            shift 2
            ;;
        --helper)
            helper="${2:?--helper requires an executable path}"
            shift 2
            ;;
        --sign-identity)
            sign_identity="${2:?--sign-identity requires a Developer ID Application identity}"
            shift 2
            ;;
        --dmg)
            make_dmg=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            usage >&2
            exit 2
            ;;
    esac
done

if [[ "$(uname -s)" != Darwin ]]; then
    printf 'The Mac app requires macOS and Xcode.\n' >&2
    exit 1
fi
if [[ "$configuration" != Debug && "$configuration" != Release ]]; then
    printf 'Unsupported configuration: %s\n' "$configuration" >&2
    exit 2
fi
if [[ -n "$helper" && ! -x "$helper" ]]; then
    printf 'Mac helper is not executable: %s\n' "$helper" >&2
    exit 2
fi

sign_code() {
    if [[ "$sign_identity" == - ]]; then
        codesign --force --sign - "$@"
    else
        codesign --force --sign "$sign_identity" --timestamp --options runtime "$@"
    fi
}

output="${output:-$mac_root/build}"
mkdir -p "$output"
output="$(cd "$output" && pwd)"
workspace="$(mktemp -d "${TMPDIR:-/tmp}/roytools-macos.XXXXXX")"
trap 'rm -rf "$workspace"' EXIT

rsync -a --exclude '/Engine/' --exclude 'xcuserdata/' "$repo_root/ios/" "$workspace/ios/"
cp "$repo_root"/{LICENSE,NOTICE,routing-rules.json,routing-version.json} "$workspace/"
catalog_dir=android/app/src/main/assets/music/data
mkdir -p "$workspace/$catalog_dir"
cp "$repo_root/$catalog_dir/"{catalog,share-pages}.json "$workspace/$catalog_dir/"

menu_bundle="$workspace/RoyToolsMenuBar.bundle"
mkdir -p "$menu_bundle/Contents/MacOS" "$menu_bundle/Contents/Resources"
cp "$mac_root/MenuBar/Info.plist" "$menu_bundle/Contents/Info.plist"
notch_root="$mac_root/Notch"
python3 - "$repo_root/ios/RoyTools/Assets.xcassets/LaunchWordmark.imageset/RoyTools.svg" \
    "$menu_bundle/Contents/Resources/MenuWordmark.svg" <<'PY'
import sys
import xml.etree.ElementTree as ET

namespace = "http://www.w3.org/2000/svg"
ET.register_namespace("", namespace)
mark = ET.parse(sys.argv[1])
root = mark.getroot()
# Crop to the original transformed outlines and preserve their two-line arrangement.
root.attrib.update(width="260", height="223", viewBox="126 145 260 223")
for path in root.iter("{%s}path" % namespace):
    path.set("fill", "#FFFFFF")
mark.write(sys.argv[2], encoding="utf-8")
PY
menu_binary="$menu_bundle/Contents/MacOS/RoyToolsMenuBar"
xcrun --sdk macosx swiftc -O -emit-library -module-name RoyToolsMenuBar -target arm64-apple-macos14.0 \
    "$mac_root"/MenuBar/*.swift "$mac_root/Sources/MacLoginLaunch.swift" \
    "$notch_root/NotchIPC.swift" "$notch_root/NotchPermissions.swift" "$notch_root/RoyToolsNotchPreferences.swift" \
    "$mac_root/Tunnel/Protocol.swift" -o "$menu_binary"
if xcrun otool -L "$menu_binary" | awk '/SwiftUI(Core)?\.framework/ { ui = 1 } END { exit !ui }'; then
    printf 'RoyToolsMenuBar must run inside Catalyst without a native SwiftUI dependency.\n' >&2
    exit 1
fi
if [[ -n "$helper" ]]; then
    bridge_symbols="$(xcrun nm -gU "$menu_binary" | awk '{print $NF}')"
    for symbol in roytools_tun_open roytools_tun_start roytools_tun_stop roytools_tun_dns roytools_tun_invalidate \
        roytools_system_proxy_set roytools_system_proxy_state; do
        if ! awk -v name="_$symbol" '$0 == name { found = 1 } END { exit !found }' <<< "$bridge_symbols"; then
            printf 'RoyToolsMenuBar is missing exported symbol %s.\n' "$symbol" >&2
            exit 1
        fi
    done
fi
sign_code "$menu_bundle"

notch_app="$workspace/RoyToolsMacNotch.app"
mkdir -p "$notch_app/Contents/MacOS" "$notch_app/Contents/Resources"
cp "$notch_root/Info.plist" "$notch_app/Contents/Info.plist"
cp "$notch_root/Resources/"{NotchPlug,NotchBolt}.png "$notch_app/Contents/Resources/"
xcrun --sdk macosx swiftc -O -parse-as-library -module-name RoyToolsMacNotch -target arm64-apple-macos14.0 \
    "$notch_root"/*.swift -o "$notch_app/Contents/MacOS/RoyToolsMacNotch"
sign_code "$notch_app"

if [[ -n "$helper" ]]; then
    python3 "$mac_root/prepare-project.py" "$workspace/ios" proxy
    shopt -s nullglob
    system_proxy_sources=("$mac_root"/SystemProxy/*.swift)
    shopt -u nullglob
    if [[ -z "${system_proxy_sources[0]:-}" ]]; then
        printf 'Native system proxy helper sources are missing.\n' >&2
        exit 1
    fi
    xcrun --sdk macosx swiftc -O -target arm64-apple-macos14.0 \
        "${system_proxy_sources[@]}" -o "$workspace/RoyToolsMacSystemProxy"
    install -m 755 "$helper" "$workspace/RoyToolsMacCore"
    sign_code "$workspace/RoyToolsMacCore"
    # Pin the executable that the daemon will copy and verify in a root-owned directory.
    python3 - "$workspace/RoyToolsMacCore" "$workspace/TUNCoreRequirement.swift" <<'PY'
import json
import subprocess
import sys
from pathlib import Path

display = subprocess.run(["codesign", "-d", "-r-", sys.argv[1]], text=True,
                         capture_output=True, check=True)
requirements = display.stdout + display.stderr
prefix = "designated => "
requirement = next(line.removeprefix("# ").removeprefix(prefix) for line in requirements.splitlines()
                   if line.removeprefix("# ").startswith(prefix))
Path(sys.argv[2]).write_text("let tunCoreRequirement = " + json.dumps(requirement, ensure_ascii=False) + "\n")
PY
    xcrun --sdk macosx swiftc -O -target arm64-apple-macos14.0 \
        "$mac_root"/Tunnel/*.swift "$mac_root/SystemProxy/Settings.swift" \
        "$workspace/TUNCoreRequirement.swift" -o "$workspace/RoyToolsMacTUN"
else
    python3 "$mac_root/prepare-project.py" "$workspace/ios"
fi

compile_conditions='$(inherited)'
if [[ -n "$helper" ]]; then
    compile_conditions+=' ROYTOOLS_MAC_PROXY'
fi
xcodebuild -project "$workspace/ios/RoyTools.xcodeproj" -scheme RoyTools \
    -configuration "$configuration" -destination 'generic/platform=macOS,variant=Mac Catalyst' \
    -derivedDataPath "$workspace/DerivedData" \
    ARCHS=arm64 CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
    "SWIFT_ACTIVE_COMPILATION_CONDITIONS=$compile_conditions" -quiet build

app="$workspace/DerivedData/Build/Products/$configuration-maccatalyst/RoyTools.app"
plutil -replace LSUIElement -bool YES "$app/Contents/Info.plist"
# The menu bar remains interactive after the last window closes. Let the host
# run its normal quit handler so playback and proxy settings can be saved.
plutil -replace NSSupportsAutomaticTermination -bool NO "$app/Contents/Info.plist"
plutil -replace NSSupportsSuddenTermination -bool NO "$app/Contents/Info.plist"
login_item="$app/Contents/Library/LoginItems/RoyToolsLoginItem.app"
mkdir -p "$login_item/Contents/MacOS"
cp "$mac_root/Login/Info.plist" "$login_item/Contents/Info.plist"
for key in CFBundleVersion CFBundleShortVersionString; do
    plutil -replace "$key" -string "$(plutil -extract "$key" raw "$app/Contents/Info.plist")" "$login_item/Contents/Info.plist"
done
xcrun --sdk macosx swiftc -O -parse-as-library -module-name RoyToolsLoginItem -target arm64-apple-macos14.0 \
    "$mac_root/Login/LoginItem.swift" "$mac_root/Sources/MacLoginLaunch.swift" -o "$login_item/Contents/MacOS/RoyToolsLoginItem"
sign_code "$login_item"
helpers_dir="$app/Contents/Helpers"
mkdir -p "$app/Contents/PlugIns" "$helpers_dir"
ditto "$menu_bundle" "$app/Contents/PlugIns/RoyToolsMenuBar.bundle"
ditto "$notch_app" "$helpers_dir/RoyToolsMacNotch.app"
media_adapter="$mac_root/Notch/MediaRemoteAdapter"
frameworks="$app/Contents/Frameworks"
resources="$app/Contents/Resources"
mkdir -p "$frameworks" "$resources"
ditto "$media_adapter/MediaRemoteAdapter.framework" "$frameworks/MediaRemoteAdapter.framework"
cp "$media_adapter/mediaremote-adapter.pl" "$resources/"
cp "$media_adapter/LICENSE" "$resources/MediaRemoteAdapter-LICENSE.txt"
sign_code "$frameworks/MediaRemoteAdapter.framework"
if [[ -n "$helper" ]]; then
    install -m 755 "$workspace/RoyToolsMacCore" "$helpers_dir/RoyToolsMacCore"
    install -m 755 "$workspace/RoyToolsMacSystemProxy" "$helpers_dir/RoyToolsMacSystemProxy"
    install -m 755 "$workspace/RoyToolsMacTUN" "$helpers_dir/RoyToolsMacTUN"
    mkdir -p "$app/Contents/Library/LaunchDaemons"
    cp "$mac_root/Tunnel/com.roylyl.tools.mac.tun.plist" "$app/Contents/Library/LaunchDaemons/"
    sign_code "$helpers_dir/RoyToolsMacSystemProxy"
    sign_code "$helpers_dir/RoyToolsMacTUN"
    geo_data="$repo_root/ios/Engine/GeoData"
    if [[ -d "$geo_data" ]]; then
        resources="$app/Contents/Resources/GeoData"
        mkdir -p "$resources"
        for name in ASN.mmdb geoip.dat geoip.metadb geosite.dat; do
            if [[ -f "$geo_data/$name" ]]; then
                cp "$geo_data/$name" "$resources/"
            fi
        done
    fi
    sign_code "$app"
else
    sign_code --entitlements "$mac_root/Config/App.entitlements" "$app"
fi

version="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
variant=NoVPN
if [[ -n "$helper" ]]; then
    variant=Proxy
fi
artifact_dir="$(mktemp -d "$output/RoyTools-$version-$variant.XXXXXX")"
ditto "$app" "$artifact_dir/RoyTools.app"
printf '%s\n' "$artifact_dir/RoyTools.app"

if [[ "$make_dmg" == true ]]; then
    payload="$workspace/dmg"
    mkdir "$payload"
    ditto "$app" "$payload/RoyTools.app"
    ln -s /Applications "$payload/Applications"
    dmg="$artifact_dir/RoyTools-$version-macOS-arm64.dmg"
    if [[ -z "$helper" ]]; then
        dmg="$artifact_dir/RoyTools-$version-macOS-arm64-NoVPN.dmg"
    fi
    hdiutil create -fs HFS+ -format UDZO -volname "RoyTools $version" -srcfolder "$payload" "$dmg"
    printf '%s\n' "$dmg"
fi
