import json
import posixpath
import sys
from xml.etree import ElementTree


def check(condition):
    if not condition:
        raise ValueError("Invalid regression evidence")


target = json.loads(sys.stdin.buffer.readline())
title = target["title"]
compiled = target["file"]


def same_file(value):
    name = posixpath.normpath(value.replace("\\", "/"))
    return name in (compiled, f'{target["folder"]}/{compiled}', f'{target["project"]}/{compiled}')


def selected(case):
    name = case.get("name", "")
    if name != title:
        prefix = title + " ("
        if not name.startswith(prefix) or not name.endswith(")") or not same_file(name[len(prefix):-1]):
            return False
    return "file" not in case.attrib or same_file(case.attrib["file"])


data = sys.stdin.buffer.read().decode("utf-8-sig")
check("<!DOCTYPE" not in data and "\0" not in data)
root = ElementTree.fromstring(data)
check(root.tag in ("testsuites", "testsuite"))
cases = list(root.iter("testcase"))
failures = list(root.iter("failure"))
check(len(cases) > 0 and not list(root.iter("error")))
for suite in root.iter():
    if suite.tag not in ("testsuite", "testsuites"):
        continue
    check(int(suite.attrib["tests"]) == len(list(suite.iter("testcase"))))
    check(int(suite.get("errors", "0")) == 0)
    check(int(suite.get("failures", "0")) == len(list(suite.iter("failure"))))
    check(int(suite.get("skipped", "0")) == len(list(suite.iter("skipped"))))
matches = [c for c in cases if selected(c)]
check(len(matches) == 1)
case = matches[0]
parents = {child: parent for parent in root.iter() for child in parent}
suite = parents[case]
check(suite.tag == "testsuite")
identity = [case.get("classname", "")]
while suite.tag == "testsuite":
    identity.append(suite.get("name", ""))
    if suite.get("file"):
        check(same_file(suite.get("file")))
    if suite is root:
        break
    suite = parents[suite]
check(case.find("skipped") is None and case.get("status", "passed") not in ("disabled", "notrun", "skipped"))
if not failures:
    check(case.get("status", "passed") in ("passed", "run", "success"))
    outcome = "passed"
else:
    check(len(failures) == 1 and case.find("failure") is failures[0])
    failure = failures[0]
    message = failure.get("message", "") + "\n" + "".join(failure.itertext())
    lines = [" ".join(line.strip().split()) for line in message.splitlines()]
    expected = "Expected: " + " ".join(target["expected"].split())
    received = "Received: " + " ".join(target["received"].split())
    check(expected != received)
    check(any("expect(received).to" + method + "(expected)" in message
              for method in ("Be", "Equal", "StrictEqual")))
    check(any(a == expected and b == received for a, b in zip(lines, lines[1:])))
    outcome = "reproduced"
print(json.dumps({"outcome": outcome, "case": case.get("name"), "suite": identity, "file": compiled}))
