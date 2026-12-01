# never-commit.awk: reads one path per line and prints each path that must
# never be committed. pre-commit runs it on the staged paths, and pre-push on
# the paths in every outgoing commit.
#
# It covers the "never commit" groups in .gitignore and a few more, checked on
# every part of the path and in any letter case:
#   - a private/, secrets/ or samples/ folder (samples/ holds real photos for
#     trying the tool by hand);
#   - .env, any *.env, and direnv's .envrc;
#   - .env.<anything>, except .env.example;
#   - key and certificate files: *.pem, *.key, *.p12, *.pfx, *.jks, *.keystore,
#     *.ppk, id_rsa*, id_ecdsa*, id_ed25519*;
#   - *.local.* (for example settings.local.json or CLAUDE.local.md);
#   - PLAN.md at the top of the repo (the private brief, kept out of git), and
#     editor copies of it there (PLAN.md~, PLAN.md.orig, .PLAN.md.swp, #PLAN.md#);
#   - a photo or video, or a sidecar that describes one, anywhere except
#     test/fixtures/ or tests/fixtures/ (in exactly that lower case), because a
#     real one can carry GPS location and other people's faces: photos (JPEG and
#     JFIF, HEIC/HEIF/HIF, AVIF, JPEG XL, WebP, TIFF, MPO, and raw files such as
#     DNG, GPR, CR2/CR3/CRW, NEF/NRW, ARW/SR2/SRF, RAF, ORF, RW2/RWL, PEF, SRW, MRW,
#     3FR/FFF, IIQ, X3F, ERF, KDC/DCR, MEF and MOS), video (MOV, MP4, M4V, 3GP/3G2,
#     AVI, MKV, M2TS/M2T, WMV, WebM, MPEG, VOB, TOD, MXF, R3D, BRAW, 360-degree
#     INSP/INSV, and .MTS and .MOD in upper case, as cameras write them; lower-case
#     .mts is a TypeScript module and go.mod a Go one), camera proxies and
#     thumbnails (LRV, LRF, THM), and sidecars (XMP metadata, SRT subtitles, which
#     drones fill with GPS). PNG and GIF are for README screenshots. Fixtures are
#     small synthetic files with made-up metadata.
#
# The hooks run it with LC_ALL=C, so tolower() lowers ASCII letters the same way
# in every locale.
{
    bad = 0
    n = split($0, part, "/")
    for (i = 1; i <= n; i++) {
        c = tolower(part[i])
        if (i < n && (c == "private" || c == "secrets" || c == "samples")) bad = 1
        if (c ~ /\.env(rc)?$/) bad = 1
        if (c ~ /^\.env\./ && c != ".env.example") bad = 1
        if (c ~ /\.(pem|key|p12|pfx|jks|keystore|ppk)$/) bad = 1
        if (c ~ /^id_(rsa|ecdsa|ed25519)/) bad = 1
        if (c ~ /\.local\./) bad = 1
    }
    if (n == 1 && tolower(part[1]) ~ /^[.#]*plan\.md/) bad = 1
    media = 0
    if (tolower(part[n]) ~ /\.(jpe?g|jfif|heic|heif|hif|avif|jxl|webp|tiff?|mpo|dng|gpr|cr2|cr3|crw|nef|nrw|arw|sr2|srf|raf|orf|rw2|rwl|pef|srw|mrw|3fr|fff|iiq|x3f|erf|kdc|dcr|mef|mos)$/) media = 1
    if (tolower(part[n]) ~ /\.(mov|mp4|m4v|3gp|3g2|avi|mkv|m2ts|m2t|wmv|webm|mpe?g|vob|tod|mxf|r3d|braw|insp|insv|lrv|lrf|thm|xmp|srt)$/) media = 1
    if (part[n] ~ /\.(MTS|MOD)$/) media = 1
    if (media && !(n >= 3 && (part[1] == "test" || part[1] == "tests") && part[2] == "fixtures")) bad = 1
    if (bad) print
}
