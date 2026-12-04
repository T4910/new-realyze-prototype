# Realyze

An AI real-estate assistant that finds property listings across portals through chat and keeps a shared catalogue of everything it has found.

## Listings

**Listing**:
One property advert on one **Site**, identified by its normalised details URL.
_Avoid_: Property, house, result

**Site**:
A property portal Realyze scrapes, such as nigeriapropertycentre.com.
_Avoid_: Source, portal, provider

**Volatile field**:
A **Listing** field that goes stale over time: price, status and availability.
_Avoid_: Live field, dynamic field

**Stable field**:
A **Listing** field that is not expected to change, such as bedrooms or location.

**Snapshot**:
A record of a **Listing**'s **Volatile fields** at the moment one of them changed.
_Avoid_: Version, history entry

**Search page**:
A cached page of results from a **Site**, keyed by normalised search parameters.
_Avoid_: Query cache, results page

## Freshness

**Freshness**:
How long ago a **Listing** or **Search page** was last scraped, shown to users as "as of …".
_Avoid_: Age, staleness

**Refresh**:
A user-triggered re-scrape of one **Listing**.
_Avoid_: Reload, re-check

**Re-check**:
A scheduled re-scrape of a **Favorite**, run on its check frequency.

**Scrape job**:
The one in-flight scrape of a **Listing** URL or **Search page**. Every request for that URL shares it, and a failed job is retried with growing delays.
_Avoid_: Task, crawl

**Back-off**:
A pause on a **Site** after repeated scrape failures, during which nothing is scraped from it.
_Avoid_: Cooldown (that is the per-**Listing** wait between **Refreshes**)

## Duplicates

**Possible duplicate**:
A pair of **Listings** that the system suspects describe the same property, while users are still voting on it.
_Avoid_: Match, suggested duplicate

**Listing group**:
The set of **Listings** that votes have confirmed describe the same property.
_Avoid_: Merge, canonical listing

## Users

**Favorite**:
A **Listing** a user is watching for changes to its **Volatile fields**.
_Avoid_: Saved property, watchlist item

**Credits**:
The balance users spend on chat messages and on **Refreshes** beyond the free daily allowance.
