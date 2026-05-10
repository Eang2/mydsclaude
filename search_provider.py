import logging
from ddgs import DDGS

logger = logging.getLogger(__name__)


def search(query, max_results=5):
    """Search DuckDuckGo and return a list of {title, url, snippet} dicts."""
    try:
        results = list(DDGS().text(query, max_results=max_results, region="wt-wt"))
        return [
            {
                "title": r.get("title", ""),
                "url": r.get("href", ""),
                "snippet": r.get("body", ""),
            }
            for r in results
        ]
    except Exception as e:
        logger.error("DuckDuckGo search failed: %s", e)
        return []
