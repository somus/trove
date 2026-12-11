#!/usr/bin/env bash
# Regenerates the extraction fixtures from src/ (public-domain text from Pride and Prejudice).
# Needs macOS (textutil, swiftc, zip). Output files are committed; run this only to change them.
# sample-scan-scripts.pdf is not made here: four pages printed from a browser and rasterised at 150 dpi, in Hindi,
# in Tamil beside English, in English, and blank.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

swiftc -O src/mkpdf.swift -o "$tmp/mkpdf"
swiftc -O src/mkphoto.swift -o "$tmp/mkphoto"

cp src/pride.txt sample.txt
textutil -convert docx src/pride.txt -output sample.docx
textutil -convert rtf src/pride.txt -output sample.rtf
"$tmp/mkpdf" text src/pride.txt sample-text.pdf Helvetica 11
# A one-page "scan": render the text, then rasterise it (no text layer).
"$tmp/mkpdf" text src/scan.txt "$tmp/scan-src.pdf" Times-Roman 16
"$tmp/mkpdf" raster "$tmp/scan-src.pdf" sample-scan.pdf 110
# The same page as a picture.
sips -s format jpeg -s formatOptions 60 -Z 1100 sample-scan.pdf --out sample-picture.jpg >/dev/null
# A picture found by what it shows: a drawing of a sailboat at sunset, made here. To those words it is at 0.77 with the
# real model, decoded by the Mac's helper or by ffmpeg, against a floor of 0.68.
"$tmp/mkphoto" sample-photo.jpg
# A sentence said aloud, about four seconds of it.
say -v Samantha -o "$tmp/speech.aiff" "Jane was caught in the rain on her way to Netherfield."
afconvert -f m4af -d aac -b 24000 -c 1 "$tmp/speech.aiff" sample-speech.m4a
# A film of twelve seconds: the page for six of them, then a plain blue, with the sentence said over it. Needs ffmpeg.
ffmpeg -v error -y -loop 1 -t 6 -i sample-picture.jpg -f lavfi -t 6 -i color=c=blue:s=320x240 -i sample-speech.m4a \
  -filter_complex "[0:v]scale=320:240,setsar=1,fps=10[a];[1:v]fps=10,setsar=1[b];[a][b]concat=n=2:v=1[v]" \
  -map "[v]" -map 2:a -c:v libx264 -pix_fmt yuv420p -g 10 -crf 32 -c:a aac -b:a 24k sample-film.mp4
# The same film as a kind of file a Mac does not read by itself.
ffmpeg -v error -y -i sample-film.mp4 -c:v mpeg4 -q:v 24 -g 10 -c:a libmp3lame -b:a 24k -ar 16000 -ac 1 sample-film.avi

cat > sample.md <<'EOF'
# Netherfield

## The news

Mrs. Bennet tells her husband that Netherfield Park is let at last, to a young man of large fortune from the north of England.

## The visit

Mr. Bennet was among the earliest of those who waited on Mr. Bingley.
EOF

cat > sample.html <<'EOF'
<!doctype html>
<html><head><title>Longbourn Letters</title></head>
<body>
<h1>Longbourn Letters</h1>
<h2>Jane at Netherfield</h2>
<p>Jane was caught in the rain on her way to Netherfield and took a violent cold.</p>
<h2>Elizabeth walks</h2>
<p>Elizabeth walked three miles across muddy fields to see her sister.</p>
</body></html>
EOF

# Minimal OOXML packages, written by hand so no office suite is needed.
mkdir -p "$tmp/xlsx/_rels" "$tmp/xlsx/xl/_rels" "$tmp/xlsx/xl/worksheets"
cat > "$tmp/xlsx/[Content_Types].xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>
EOF
cat > "$tmp/xlsx/_rels/.rels" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>
EOF
cat > "$tmp/xlsx/xl/workbook.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Household" sheetId="1" r:id="rId1"/></sheets></workbook>
EOF
cat > "$tmp/xlsx/xl/_rels/workbook.xml.rels" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>
EOF
cat > "$tmp/xlsx/xl/worksheets/sheet1.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Expense</t></is></c><c r="B1" t="inlineStr"><is><t>Pounds</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Ribbons for the Meryton assembly</t></is></c><c r="B2"><v>12</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Carriage to Netherfield</t></is></c><c r="B3"><v>30</v></c></row></sheetData></worksheet>
EOF
(cd "$tmp/xlsx" && rm -f "$here/sample.xlsx" && zip -qX -r "$here/sample.xlsx" '[Content_Types].xml' _rels xl)

mkdir -p "$tmp/pptx/_rels" "$tmp/pptx/ppt/_rels" "$tmp/pptx/ppt/slides"
cat > "$tmp/pptx/[Content_Types].xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>
EOF
cat > "$tmp/pptx/_rels/.rels" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>
EOF
cat > "$tmp/pptx/ppt/presentation.xml" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>
EOF
cat > "$tmp/pptx/ppt/_rels/presentation.xml.rels" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>
EOF
for n in 1 2; do
  if [ "$n" = 1 ]; then text="The Bennet family of Longbourn"; else text="Mr. Darcy declines to dance at the assembly"; fi
  cat > "$tmp/pptx/ppt/slides/slide$n.xml" <<EOF
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Text"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>$text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>
EOF
done
(cd "$tmp/pptx" && rm -f "$here/sample.pptx" && zip -qX -r "$here/sample.pptx" '[Content_Types].xml' _rels ppt)

ls -l "$here" | grep sample
