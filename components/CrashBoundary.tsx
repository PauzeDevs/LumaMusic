import { Component, type ErrorInfo, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { recordCrash, shareCrashLog } from "../services/crashLog";

type Props = { children: ReactNode };
type State = { error: Error | null };

/**
 * Last-resort render boundary: a screen crash shows a recoverable fallback
 * (and writes the stack to crash-log.txt) instead of a blank/dead app.
 * Deliberately free of theme/store imports — whatever crashed may be in
 * there, and the fallback must render no matter what.
 */
export class CrashBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    void recordCrash("render", error, info.componentStack);
  }

  private retry = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <View style={styles.container}>
        <Text style={styles.title}>Something went wrong</Text>
        <Text style={styles.body}>
          LumaMusic hit an error and saved a crash log. Try again, or share the log so it can be fixed.
        </Text>
        <Pressable style={styles.primaryButton} onPress={this.retry} accessibilityRole="button" accessibilityLabel="Try again">
          <Text style={styles.primaryButtonText}>Try again</Text>
        </Pressable>
        <Pressable
          style={styles.secondaryButton}
          onPress={() => void shareCrashLog()}
          accessibilityRole="button"
          accessibilityLabel="Share crash log"
        >
          <Text style={styles.secondaryButtonText}>Share crash log</Text>
        </Pressable>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#07090D",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    gap: 14
  },
  title: { color: "#FFFFFF", fontSize: 22, fontWeight: "700", textAlign: "center" },
  body: { color: "rgba(255,255,255,0.65)", fontSize: 15, lineHeight: 21, textAlign: "center" },
  primaryButton: {
    marginTop: 10,
    minHeight: 48,
    paddingHorizontal: 28,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF"
  },
  primaryButtonText: { color: "#07090D", fontSize: 15, fontWeight: "700" },
  secondaryButton: {
    minHeight: 48,
    paddingHorizontal: 28,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.35)"
  },
  secondaryButtonText: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" }
});
