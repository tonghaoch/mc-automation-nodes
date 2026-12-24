import json
import sys
from xml.etree import ElementTree


def require(condition):
    if not condition:
        raise ValueError("Invalid JUnit counts")


data = sys.stdin.buffer.read().decode("utf-8-sig")
require("<!DOCTYPE" not in data and "\0" not in data)
root = ElementTree.fromstring(data)
require(root.tag in ("testsuite", "testsuites"))
require(not any(node.tag in ("failure", "error") for node in root.iter()))
for suite in root.iter():
    if suite.tag not in ("testsuite", "testsuites"):
        continue
    cases = list(suite.iter("testcase"))
    skipped = sum(case.find("skipped") is not None for case in cases)
    require(int(suite.attrib["tests"]) == len(cases))
    require(int(suite.get("failures", "0")) == int(suite.get("errors", "0")) == 0)
    require(int(suite.get("skipped", skipped)) == skipped)
    if suite is root:
        require(len(cases) > skipped)
        result = {"passed": len(cases) - skipped, "total": len(cases)}
print(json.dumps(result))
