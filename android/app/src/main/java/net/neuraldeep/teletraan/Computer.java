package net.neuraldeep.teletraan;

import java.io.IOException;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The paired computer: where it is, how to know it, and what lets this phone in. */
final class Computer {
    private final JSONObject kept;
    private final Link link;
    /** The address that worked last. */
    private int at;

    Computer(String text) throws Exception {
        kept = new JSONObject(text);
        link = new Link(kept.getInt("port"), kept.getString("print"));
    }

    String name() {
        return kept.optString("computer", "Your computer");
    }

    String text() {
        return kept.toString();
    }

    /** Reads the code from the computer's screen, and asks that computer to let this phone in. */
    static Computer pair(String code, String phoneName) throws Exception {
        JSONObject read;
        try {
            read = new JSONObject(code.trim());
            if (read.getInt("teletraan") != 1) throw new JSONException("another version");
        } catch (JSONException e) {
            throw new IOException("That is not a code from Teletraan I. Press Phone on your computer to get one.");
        }
        Computer computer = new Computer(read.toString());
        Link.Answer answer = computer.post("pair", new JSONObject().put("code", read.getString("code")).put("name", phoneName).toString(), null);
        JSONObject body = new JSONObject(answer.body);
        if (answer.status != 200) throw new IOException(body.optString("problem", "The computer did not let this phone in."));
        computer.kept.remove("code");
        computer.kept.put("token", body.getString("token")).put("computer", body.getString("computer"));
        return computer;
    }

    Link.Answer call(String name, String body) throws IOException {
        return post(name, body, kept.optString("token"));
    }

    /**
     * Tries the computer's addresses, the last good one first. Only a failure to reach it moves on to the next one,
     * because a call that arrived must not be sent twice.
     */
    private Link.Answer post(String name, String body, String token) throws IOException {
        JSONArray hosts = kept.optJSONArray("hosts");
        IOException last = new IOException("The computer gave no address.");
        for (int i = 0; hosts != null && i < hosts.length(); i++) {
            int index = (at + i) % hosts.length();
            try {
                Link.Answer answer = link.post(hosts.optString(index), name, body, token);
                at = index;
                return answer;
            } catch (java.net.ConnectException | java.net.NoRouteToHostException | java.net.UnknownHostException e) {
                last = e;
            } catch (java.net.SocketTimeoutException e) {
                if (!String.valueOf(e.getMessage()).contains("connect")) throw e;
                last = e;
            }
        }
        throw last;
    }
}
