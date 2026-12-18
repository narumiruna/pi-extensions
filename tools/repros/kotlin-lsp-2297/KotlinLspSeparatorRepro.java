import java.io.File;
import java.util.regex.Matcher;

class KotlinLspSeparatorRepro {
    public static void main(String[] args) {
        String sep = args.length == 0 ? File.separator : args[0];
        if (!sep.equals("\\")) throw new AssertionError("Expected Windows path separator");
        if (!"demo-debug".replaceAll("-", "/").equals("demo/debug")) {
            throw new AssertionError("POSIX control failed");
        }
        try {
            "demo-debug".replaceAll("-", sep);
            throw new AssertionError("Expected the original replacement to fail");
        } catch (IllegalArgumentException expected) {
            System.out.println("Original replacement failed: " + expected.getMessage());
        }
        String fixed = "demo-debug".replace("-", sep);
        if (!fixed.equals("demo\\debug")
                || !fixed.equals("demo-debug".replaceAll("-", Matcher.quoteReplacement(sep)))
                || !"debug".replace("-", sep).equals("debug")) {
            throw new AssertionError("Literal replacement did not preserve expected paths");
        }
        System.out.println("Literal replacement passed: " + fixed);
    }
}
