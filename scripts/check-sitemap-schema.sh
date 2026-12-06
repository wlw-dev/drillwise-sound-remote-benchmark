#!/bin/sh
# Validate a built sitemap or a downloaded copy against the declared namespaces.
set -eu
sitemap=${1:?Usage: sh scripts/check-sitemap-schema.sh path/to/sitemap.xml}
schema_dir=$(mktemp -d)
trap 'rm -rf "$schema_dir"' EXIT

curl -fsSL https://www.sitemaps.org/schemas/sitemap/0.9/sitemap.xsd -o "$schema_dir/sitemap.xsd"
curl -fsSL https://www.google.com/schemas/sitemap-image/1.1/sitemap-image.xsd -o "$schema_dir/image.xsd"
curl -fsSL https://www.google.com/schemas/sitemap-video/1.1/sitemap-video.xsd -o "$schema_dir/video.xsd"
curl -fsSL https://www.w3.org/2002/08/xhtml/xhtml1-strict.xsd -o "$schema_dir/xhtml.xsd"
curl -fsSL https://www.w3.org/2001/xml.xsd -o "$schema_dir/xml.xsd"

cat > "$schema_dir/combined.xsd" <<'XSD'
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <xs:import namespace="http://www.sitemaps.org/schemas/sitemap/0.9" schemaLocation="sitemap.xsd"/>
  <xs:import namespace="http://www.w3.org/1999/xhtml" schemaLocation="xhtml.xsd"/>
  <xs:import namespace="http://www.google.com/schemas/sitemap-image/1.1" schemaLocation="image.xsd"/>
  <xs:import namespace="http://www.google.com/schemas/sitemap-video/1.1" schemaLocation="video.xsd"/>
</xs:schema>
XSD
cat > "$schema_dir/catalog.xml" <<'CATALOG'
<catalog xmlns="urn:oasis:names:tc:entity:xmlns:xml:catalog">
  <system systemId="http://www.w3.org/2001/xml.xsd" uri="xml.xsd"/>
  <uri name="http://www.w3.org/2001/xml.xsd" uri="xml.xsd"/>
</catalog>
CATALOG
XML_CATALOG_FILES="$schema_dir/catalog.xml" xmllint --nonet --noout --schema "$schema_dir/combined.xsd" "$sitemap"
